# Phase 12: any organisation

Plan, 21 Dec 2026. **Wave 1 approved by the owner the same day** ("Approve wave 1, build and merge, hold 12.7 until I check"),
with the recommended answer to all 13 decisions at the end. **The owner checked 12.7's worked
examples and answered "Go with recommended rota" (22 Dec 2026).** Waves 2 to 6 are not approved.

**Why:** the owner wants Metalira Ops to be "the Rippling of Nigeria", for any type of organisation. Today it assumes a company
that sends staff to guard or clean someone else's building. A shop, factory or charity would meet 4 problems on day one:
client billing screens it can't switch off, invite links that offer only Guard, Cleaner or Supervisor as frontline jobs,
words like "site" and "client" everywhere, and extra pay it may not owe when staff work a changing rota at its own premises.

Schools, clinics and hospitals are not target organisations (owner, 21 Dec 2026). Wave 1 (9 slices) removes those problems. Waves 2 to 6 (28 slices) add what Rippling has and Metalira doesn't.

## Not changing

- **No holding money.** Payroll stays a bank file the customer uploads. Clients pay into the customer's own account.
- **Two-person rule** on payroll release and bank changes. Nothing in this phase can remove it.
- Money stays whole kobo. Pay rates and rules are dated versions. History is added to, never rewritten. Posted documents are never edited.
- Notices stay email or in-app. No SMS, no WhatsApp.
- NIN, BVN, bank and pension numbers stay encrypted and masked.
- **Phase 11 simplicity.** Every new module has a switch, is off by default, and while off it is absent from the menu, Home, emails and Lira.
- Naira and Nigeria only.
- No invented tax or labour-law rules. Anything unconfirmed is marked "confirm with an adviser".

## Where the app stands today (checked in the code on `main`, 21 Dec 2026)

| Area | Today | Where |
|---|---|---|
| Company switches | An owner or admin can switch 3 parts: Shifts, People, Payroll | `src/lib/modules.ts`, migration `20261120100000` |
| Other switches | Projects, Revenue, Costs and Stores can be switched off, but only by Metalira support | `src/lib/admin/modules.ts`, migration `20261213120000` |
| Clients and billing | Clients, Ready to bill, Invoices and Money in have no switch at all | `src/lib/nav.ts` |
| First-day questions | Kind of company offers 4: Security, Cleaning, Facility management, Other | `src/lib/setup/answers.ts`, migration `20261222100000` |
| "Do you send invoices?" = No | Only changes the Home checklist. The billing menu stays | `src/lib/setup/checklist.ts` |
| First checklist step | "Add your first site" sends a company with no client to "Add the client first" | `src/lib/setup/checklist.ts` |
| Invite a person | One of 7 fixed roles. Frontline: Guard, Cleaner, Supervisor. The role sets the job title. Form starts on Guard | `src/lib/self-onboarding.ts`, migration `20261122300000` |
| Lira invites | Guards, cleaners and supervisors only | `src/server/lira/invite-payroll-cards.ts` |
| Employment types | 4: permanent, contract, casual, daily | migration `20261116103000` |
| Unpaid people | Everyone employed is in the pay run. Someone with no pay rate blocks it | `src/lib/payroll/run.ts` (`no_pay_rate`) |
| Own premises | "Offices" (head office and branches) with geofence, posts, rotas and clock-in | `src/lib/office-sites.ts`, Settings > Offices |
| Pay at own premises | Working days are the person's usual days, not the rota | `src/lib/payroll/inputs.ts`, `docs/PHASE_6.md` "HO.2" |
| Departments | A flat list, each with a head | Settings > Departments |
| Words | "site" appears on 709 lines in 87 screen files, "client" on 863 lines in 215 (rough, includes code names) | `src/app/app/` |
| Sample setups and help | Security, cleaning and facility only | `src/lib/setup/starter-kits.ts`, `content/help/` |

## Corrections to the research

1. **Branches already exist.** They are "offices", with geofence, rotas and clock-in. What is missing is the word and department levels.
2. **Some switches exist** (Projects, Revenue, Costs, Stores), but the customer can't use them. A custom role can also hide parts for some staff.
3. **"No invoices" is not "no clients".** A guarding firm that invoices outside Metalira still needs clients and their sites to build rotas.
4. **Rota pay is narrower than reported, and errs the other way.** A salaried person employed all month gets the same base salary either way.
   Daily and hourly staff are paid by days and hours. Overtime, lateness and leave counting already use the rota.
   The difference: a shift on a day outside the person's usual days counts as an **off day** and pays one extra shift on top of salary.
   A weekend rota today can therefore pay more than intended. A fixed pattern (say Wed to Sun) already works if each person's usual days are set.
5. **Missed: unpaid people block payroll.** A charity volunteer or an unpaid board member stops the run.
6. **Missed: switching billing off has side effects.** As built, it would also hide Reports (with the accountant pack's payroll
   figures) and the matching of salary debits from a bank statement.
7. **Job titles can already be changed** on the person page after approval. The limit is on the invite.
8. **Charity, retail and factory certificate lists don't exist yet** (`src/lib/certificates/presets.ts`).
9. **More employment types is not just a longer list.** Probation, daily-worker exemptions and payslip checks read the type.

## Wave 1: any organisation can use it

Every slice: its own pull request; row-level security, isolation test and audit row for any new table; the deletion bypass and data export
entry new tables need; plain words for every new refusal; help page; Lira follows the switch; CI green; 390px and 1440px.

### 12.0 Switch off Clients and billing, and Projects

**Customer sees:** Settings > Company > Modules has 2 more switches: "Clients and billing" and "Projects". A shop chain turns billing off and
the menu loses Clients, Ready to bill, Invoices, Money in and Revenue. Home, emails and Lira stop mentioning them. Rotas, clock-in,
leave and payroll work at its branches as before. Nothing is deleted.

**What changes**
- Migration `..._company_sections.sql`: `organisations.billing_enabled` (default true). New function `set_company_sections(org, billing, projects)`
  for owner and admin, audited. A switch Metalira support locked stays locked (`modules_locked` gains `billing`).
- Reuse the existing area machinery: `private.company_areas_off` returns the billing areas when off. Restate `private.hidden_area_org_ids`
  and `private.area_write_guard`, which keep their own lists of switches. The database then refuses reads and writes, not only the screens.
- Refuse switching off while there are active contracts or unpaid posted invoices: "3 invoices are unpaid. Collect or credit them first."
- Client reminder emails (`/api/cron/billing`, `reminder_candidates`) also check the switch.
- App: `src/lib/modules.ts`, `src/lib/admin/modules.ts`, `src/server/identity/session.ts`, `src/server/home/daily-digest.ts`,
  modules form, admin portal module list. Refusal wording for "switched off by your company" (today it says "Contact Metalira support").
- Reports: stays in the menu for payroll. The accountant pack works with payroll alone and leaves out invoice files.
- Salary debit matching: stays available under "Pay staff" when billing is off. This needs the statement upload and "Money out"
  screens to remain while client-payment screens go. The money review checks this split first.
- Settings cards for billing, the collection bank account and its verification are hidden. PDF styles stay (payslips).
- Home checklist: with billing off, the first step is "Add your first branch" and opens the office form.
- Existing companies: nothing changes. Both switches stay on.

**Risks:** hiding the clients area must not hide offices (site rows are readable through Settings, and a test proves it). The subscription's
plan table is not tied to these switches, so a company could pay for billing it has switched off; show the right plan on Subscription.

**Tests and done when:** unit (menu per role and switch); database (every billing table refuses with billing off, offices and payroll still
work, another company unaffected, locked switch); e2e (a new organisation with billing off builds a branch, rota, clock-in and pay run;
an existing company's menu is unchanged). Done when that e2e passes and no billing word shows on Home, the menu or the morning email.

**Reviews:** security and money. **Size:** large. **Needs:** nothing. Goes first.

##### What 12.0 built

Branch `slice/12-0-company-sections`, migration `20261227100000_company_sections.sql`.

- **The switches.** Settings > Company > Modules has "Clients and billing" and "Projects", saved apart from the module switches so a
  refusal never holds the others up. Turning one off asks first. `set_company_sections(org, billing, projects)`: owner and admin (super
  admin through their packs), a trusted session, one audit row (`company.sections_changed`), nothing written when nothing changes.
  `organisations.billing_enabled` is new and on for every company; Projects uses AP.3's `projects_enabled`. No row is ever deleted.
- **Refused while money is open (MLSW1).** "Clients and billing can't be switched off yet. 2 contracts are active. End them first.
  3 invoices are unpaid. Collect or credit them first." The company row is locked first, and a contract starting or an invoice being
  posted takes a share lock on it, so neither slips past the count. Metalira support is held to the same rule. Projects has no condition.
- **Warned about the rest (money review M1).** Before Clients and billing goes off, the confirmation counts everything else that waits:
  approved work not billed (and how much of it has no rate yet), timesheet days still waiting for approval on clients' posts, with Ready
  to bill's own estimate, draft invoices, paid deposits not yet taken off a final invoice, signed-off stages, costs to charge (at cost,
  before markup), client credit, unmatched statement credits, WHT and VAT proofs, receipts not emailed, a bank verification. All of it stays saved but isn't billed or chased while the part is off. A person
  ticks that they saw it, and the figures are checked again at Confirm (MLSW2).
- **Locks.** `modules_locked` gains `billing`. A part Metalira support locked can't be switched on by the company (MLMO5), and its
  refusals say "by Metalira support". A part the company switched off has its own words: "Clients and billing is switched off for your
  company. An owner or an admin can switch it on in Settings, Company." A custom role's hidden area keeps its own words.
- **How it is enforced.** `private.company_areas_off` returns the five billing areas (Clients, Ready to bill, Invoices, Money in,
  Revenue) or Projects when off, so every CR.4 check refuses them. Tables another area also opens needed more: `private.section_tables`
  lists each part's tables, each has a restrictive read policy, `area_write_guard` refuses signed-in writes (MLAR1), and
  `section_new_row_guard` refuses new rows from every writer, the secret key included. Definer reads check it one by one.
- **Offices keep working.** A client's site belongs to billing, an office to nobody, decided row by row. Posts, rosters, clock-in,
  timesheets and payroll at offices are unchanged.
- **Bank statements and salary matching** (decision 10) belong to Money in while billing is on and to Payroll while it is off. With
  billing off they sit under "Pay staff" as "Bank statements" and "Salary payments"; money in is kept on the statement and never
  matched to a client.
- **Editing a client's project while billing is off** keeps its contract and site (`save_project`), since the person can't see either.

**Inventory: every place the switches reach.** B is Clients and billing, P is Projects.

| Place | What happens while the part is off |
| --- | --- |
| Tables | B: `clients`, `client_contacts`, `contracts` and its sites, changes, documents and rebill terms, `rate_cards` and lines, `invoices` and lines, sources, documents and sends, `credit_notes` and lines and documents, `payments`, `payment_allocations`, `match_proposals`, `client_credit_*`, `credit_refund_matches`, `receipts` and lines, documents and cancellations, `reminder_pauses`, `wht_credit_note*`, `vat_withholding_proof*`, `billing_settings`, `small_business_declarations`, `bank_verification*`, client `sites` (writes), project milestones. P: `projects` and every `project_*` table. No reads, no changes. `private.section_tables` is the list; a test compares it with `private.area_tables`, so a new billing table can't be missed |
| New rows by the secret key or a daily job (the restore drill pauses these checks, so a backup still restores) | Clients, contracts (new or starting), invoices (new or posted), credit notes, payments, bank verifications, projects, milestones, stage decisions; a cost tagged to a client or contract or rebilled (B) or to a project (P); a stock movement for a project; an incident shared with a client |
| Definer reads | Ready to bill, draft inputs, invoice balances, client billing, invoice and receipt files, rate card dates, stage billing, contract welcome, crew day clients, rosterable sites, a worker's project names and tasks |
| Menu, section tabs, business chain | The items go. With billing off "Clients and billing" becomes "Projects", or goes if that is off too |
| Direct links and old bookmarks | "This part is switched off", with who can turn it on; owners and admins get the button. A role that could never open the page still gets "no access" |
| Home | Description, empty sentence, Today rows, bell and chain without billing or projects |
| First steps | "Add your first branch" opens the office form; no client, contract or invoice step. The older wizard's client and invoice steps show the switched-off page |
| Settings | Billing and Bank account verification go; "Company bank account", "Money" and "Offices and posts" reworded; PDF styles stay; Subscription preselects the Workforce plan during a trial |
| Data exports | The company export and a person's copy still hold the rows and files of a part that is off; the README says so |
| People | Mapping offers branches and offices only, no project, and keeps the projects people are on while either part is off (only a move to an office ends them); the import holds a row naming a client, project or client site and offers to import without it |
| Roster, live attendance, patrols, incidents, timesheets | Only offices in the pickers; no "not billed" or client line; no "share with the client" |
| Costs, Stores | Costs go to a branch or a person, never rebilled; no project choice with P off. Stock already sent to a client's site or a project can still be returned, up to what is out there |
| Projects with B off | New projects are internal; an older client project keeps its tasks and stages, without client, contract, amount or "bill"; a stage with an amount says it will be billed if the part is switched on, without the figure |
| Reports | Client service report goes; the accountant pack has the payroll files alone, says what it left out, and follows Payroll |
| Lira | Reads and cards of the part aren't offered and are refused at Confirm; told apart from a part Metalira support locked |
| Emails and daily jobs | No invoice reminders or receipts, no project task reminders or project notices; the morning email drops its line about invoices and its task row |
| Signed-out client links | The stage accept link answers its usual refusal. Contract welcome isn't sent |
| Files and routes | Invoice, receipt, credit note, contract document, service report and accountant pack routes check the area and give the words above |
| Worker app | Tasks and the Project row go with P off |
| Admin portal | Clients and billing is a module support can add or remove, on a customer and when provisioning |
| Help | New page "Switch off parts of the app you don't use" |

**Left as they are, on purpose**
- Names of client sites stay readable on past shifts and timesheets, and past shifts there stay in the roster's history.
- A person's old mapping to a client site stays until someone changes it. New ones are refused (MLAS4).
- An old cost can still be reversed while billing is off.
- A receipt that wasn't emailed before billing went off isn't emailed later, even once it is back on. The confirmation says so.
- Owners still get the security emails about a bank verification started before billing was switched off.
- Custom roles keep their ticks, so switching a part back on brings each role back as it was.
- Help pages stay readable for everyone.

**Claude defaults, for the owner to confirm**
1. The company bank account page stays while billing is off, as "Company bank account". The plan said to hide it, but payroll matching
   needs the account the statements belong to. Verification is hidden.
2. Projects can be switched off at any time, open projects included.
3. The switch is on screen only, not a Lira card.
4. Metalira support can't switch billing off either while contracts or unpaid invoices stand.
5. Revenue goes with Clients and billing. Costs and Stores stay, and have no switch of their own for the company.
6. With billing off, a custom role needs both Money in and Payroll ticked to see bank statements.
7. The import holds rows that name a client, project or client site rather than dropping the names silently.
8. The Workforce plan is preselected during a trial when billing is off. Nobody's plan changes.
9. With billing off, every new project is the company's own.

##### Review fixes

Two independent reviews of PR #266 (22 Dec 2026): no High, 6 Medium. All fixed in the same migration.

- **S-M1, ending a solo bank confirmation.** With billing off, an approver joining failed, because the database's own `reverted` decision
  was refused. `area_write_guard` now lets through only that row: written by a trigger, `reverted`, nobody named as deciding. A signed-in
  person still can't write one. The emailed cancel link and the daily jobs were checked and work while billing is off. No other trigger
  writes to a part's table from outside it.
- **S-M2, the company export.** It now holds the rows and files of a part the company or Metalira support switched off, read through
  `data_export_off_tables` and `data_export_rows`. They answer only the person who began that export, for 20 minutes, and only for tables
  of a part that is off. What a custom role hides stays hidden. The README and Settings > Data and export say what is in and out. A part
  switched while the export runs makes it "not complete".
- **S-M3, a person's copy.** Their project tasks come with Projects off, the same way. If anything can't be read the copy says "not
  complete" and the request stays open.
- **M-M1, money still waiting.** The warning above. `billing_waiting` (owner and admin) gives the counts, with naira only where the role
  already sees it; approved work is priced by the billing engine, the figure on Ready to bill. The audit row keeps the counts.
- **M-M2, projects on a mapping.** With either part off, saving someone's mapping (one person, bulk replace, Lira's cards) keeps their
  projects. A move to an office still ends them. Naming a new project is refused (MLAS5). The import only adds to new people.
- **M-M3, stock coming back.** Returns from a client's site or a project work while the part is off, up to what is still out there
  (MLSKC for a site, MLPJC for a project), in the form, the function and the table's own trigger. Nothing new goes out.
- **Lows.** Statement credits are compared with invoices again when billing comes back on; a stage says it has an amount without the
  figure; a cost says "Kept from before" instead of "Client: Not found"; `small_business_turnover` is refused while billing is off;
  `crew_today` names no client; `set_company_sections` refuses Lira (MLDX0).
- **Tests.** `tests/rls/company-sections-review.test.ts` (waiting figures, round trip of balances, unbilled work, stages and costs,
  exports, mapping, stock, stage link, statements for custom roles, two-connection races), `tests/rls/company-sections-payroll.test.ts`
  (the real payroll engine pays the same to the kobo with both parts on and off, labour cost included), and cases in the bank
  verification, admin portal, small-business VAT and supervisor files.

**Second review of PR #266 (22 Dec 2026): no High, 1 Medium. Fixed in the same migration.**

- **M1-a, days waiting for approval.** The warning left out timesheet days still waiting for approval on posts that bill. They are now a
  line of their own (`pending_days`, exactly `unbilled_inputs`' conditions), part of the figures checked at Confirm, with Ready to bill's
  estimate for roles that read that page. A company whose last contract ended with only such days waiting has to tick too.
- **Money 1 to 3.** "n have no rate yet" beside a figure that leaves work out; paid deposits not yet deducted (`deposit_facts`); costs say
  "at cost, before markup".
- **Money 4, Metalira support.** Removing billing tells support what still waited and writes it in the platform log and the company's
  audit log, as counts. Switching it back on compares the statement credits with the invoices again; that read now uses the secret key
  (`match_inputs`, the server only) whoever switches it on, and shows them nothing.
- **Money 6, tests.** The posting race runs with every other invoice paid; a return's value is checked with a part off; two returns at
  once (MLSKC).
- **Security L-A.** `data_export_rows` keeps the row rules of three select policies: the hidden "No fixed site" link in `contract_sites`,
  and uploads somebody else started in `bank_verification_uploads` and `cost_evidence_uploads`. The other tables' policies were read one
  by one and have none that applies to an owner's export. A test reads every table both ways and compares the rows.
- **Security L-B, L-C and Money 5.** The audit row keeps counts only. The price of the work no longer goes to the database at all; the
  server still prices it again at Confirm and refuses a figure that changed.

**Claude defaults from the fixes, for the owner to confirm**
10. The audit row and the platform log keep the counts of what waited, never naira, because people who don't see a figure on screen read
    those logs.
11. When billing comes back on, credits are only suggested against invoices, never confirmed.
12. HR's copy of a person's data includes their project tasks though HR doesn't open Projects; it leaves out costs, and the README says so.
13. While billing is off, a return counts what is out per item and site across all stores.
14. Nobody can be newly put on a project while either part is off.

**Known gap.** Rotation patterns don't run at offices (since L2.19). A company with only its own branches can't use them yet.

### 12.1 Organisation types and the first day

**Customer sees:** "What kind of organisation are you?" with Charity or NGO, Shop or retail, Factory, Office or professional,
Security, Cleaning, Facility management, Other. Then "Do you work for client organisations?" with 3 answers:
we invoice them from Metalira; we have their sites but invoice elsewhere; no.

**What changes**
- Migration `..._organisation_types.sql`: widen the two database checks (`company_setup_answers.industry`, `organisations.industry`);
  add `company_setup_answers.has_clients`; restate `private.setup_answers_plan` and `save_setup_answers` so "no" switches billing off
  and Projects off.
- App: `src/lib/setup/answers.ts` (twin of the database function), `src/lib/company.ts` industry list, start form, checklist, help filters.
- Change "Nigerian service companies" in Lira's instructions (`src/server/lira/prompt.ts`) and `docs/PRODUCT.md` (decision 3).
- Existing companies are not asked again. They can change their type in Settings > Company; that changes no switch.

**Risks:** a wrong answer hides billing. The switch in Settings undoes it, and the first-day screen says so.

**Tests and done when:** every answer combination gives the same result in app and database; e2e for a shop (no billing) and a security
firm (unchanged). Done when a shop reaches its first branch without seeing the word "client".

**Reviews:** standard. **Size:** medium. **Needs:** 12.0.

#### What 12.1 built

**In plain words.** The first-day screen offers 8 kinds of organisation and asks "Do you do work for other organisations?" A shop answers
"No": Clients and billing, and Projects, start off, and its first step is its own branch. The word "client" doesn't appear on the way
there. The screen says what it left off and where to turn it on.

| Answer | Stored as | What it does |
| --- | --- | --- |
| Yes, and we invoice them from Metalira | `has_clients` true, `sends_invoices` true | Both parts stay as they are; invoice steps in the checklist when there is no staff to roster |
| Yes, but we invoice them somewhere else | true, false | Both parts stay as they are (client sites need them); no invoice steps |
| No | false, false | Both parts off |

| Part | What changed |
| --- | --- |
| Database (`20261229130000_organisation_types.sql`) | Both industry checks widened; `company_setup_answers.has_clients` (null for everyone who answered before); `setup_answers_plan` and `save_setup_answers` restated from 11.5 with one more argument |
| "No" | Runs 12.0's own `set_company_sections`: same lock, audit row, support locks and refusals. An active contract or unpaid invoice (MLSW1), or work or money waiting (MLSW2), refuses the whole save and the screen says what to do |
| New refusal | MLSQB: invoices from a company that said it works for nobody |
| App twin | `planSetup` in `src/lib/setup/answers.ts`; the RLS test compares all 8 kinds, 5 staff bands, payroll and the 3 client values under 8 sets of support locks |
| Settings > Company | "Industry" is now "Kind of organisation", with charity, shop and factory added. Changing it moves no switch; the checklist's guide, help and Lira follow the new kind |
| Changed answers | The first-day answers are never edited. A company that said "No" and later switches billing on is treated as one that invoices: it gets the invoice steps and "Get ready to bill" |
| Wording | Lira's instructions say "Nigerian organisations"; `docs/PRODUCT.md` has the wider audience; "We run staff at client sites" is now "We run staff on shifts" |

**Existing companies** aren't asked again, and the migration changes no row of theirs.

**How to check:** sign up as a new company, choose Shop or retail and "No", then follow "Add your first branch". Turn Clients and billing
on in Settings > Company > Modules and see it come back.

**Claude defaults, for the owner to confirm**
1. The question says "other organisations", not "client organisations" as planned, because a shop would have read the word "client"
   before its first branch.
2. "We invoice elsewhere" keeps billing on, because client sites and their rotas belong to that part.
3. An office is stored as the existing "professional services". With no staff and no payroll it starts as a services business, like
   Other; with staff, as a workforce business. Charity, shop and factory are always workforce.
4. "Other" keeps an earlier industry only when the list has no answer for it (staffing, field sales, logistics, digital services).
5. Work or money waiting also blocks "No" on the first day, because that screen doesn't show the list a person must confirm.
6. The four new kinds have no starter examples or guide yet (three got theirs in slice 12.8; an office has none).
7. "No" turns Projects off even when projects are open. Nothing is deleted, and they come back when it is switched on again.

##### Review fixes

An independent review of PR #267 (22 Dec 2026): no High, 2 Medium, 6 Low. All fixed in the same migration.

- **M1, "Clients" beside the first-day screen.** While that screen shows and the company hasn't answered it, the menu leaves out Clients
  and billing, Revenue and Projects. The pages still open by link, and the menu is whole again on any other page. The sign-in and sign-up
  side panel no longer says "service companies" or "clients". The browser test now reads the whole visible page.
- **M2, help for the new kinds.** Incidents, patrol rounds and project tasks are for every kind of organisation. A kind with no help page of
  its own no longer narrows Lira's help search.
- **L1, a "yes" never turns a part on.** What Metalira support set up without, or an owner turned off, stays off, and the screen says so.
- **L2, just me, "No", no payroll.** Home still offers "Add your first branch".
- **L3, the way back.** That company's Home checklist says what is off and links to the switch.
- **L4, locked parts.** If support has locked a part the answers ask for, the screen says "Metalira support has turned Billing off for your
  company."
- **L5.** Default 7 above.
- **L6.** "Industry" is gone from Lira's company card, Costs and Stores. No recorded Lira replay changed.

### 12.2 Any job title on invites

**Customer sees:** People > Onboard asks "Manager app or phone app?", then a job title typed freely: "Cashier", "Machine operator",
"Store keeper". Crew supervisor stays a choice. Nothing starts on "Guard".

**What changes**
- Migration `..._invite_job_titles.sql`: `onboarding_invites.job_title` (same text checks as a person's job title, no web links);
  a new frontline role value `staff`; the invite can't change its title after sending; restate the create, resend and approve functions
  and `private.onboarding_job_title`.
- App: `src/lib/self-onboarding.ts`, onboarding forms, invite email, Lira's invite card and `LIRA_INVITE_ROLES`, help page.
- Who may invite managers doesn't change: HR still can't.
- Old invites with guard or cleaner keep working. No backfill.

**Risks:** a typed title appears in an email to a new person, so the text checks matter.

**Tests and done when:** HR invites "Cashier" and approves; HR still can't invite a manager; links in a title are refused.

**Reviews:** security. **Size:** small. **Needs:** nothing.

##### What 12.2 built

Branch `slice/12-2-invite-job-titles`, migration `20261229100000_invite_job_titles.sql` (no new table, no new refusal code).

- **The form (People > Onboard).** "Manager app or phone app?" with nothing chosen. Phone app: type any job title, or choose Crew
  supervisor. Manager app: choose the role from a list that starts empty. HR sees no manager app and gets the phone app part only.
- **The database.** `onboarding_invites.role` (text with a check, not an enum) takes `staff`; `job_title` holds the typed title, on `staff`
  invites only. `guard` and `cleaner` stay valid, so invites already sent can be opened, sent again and approved. Nothing is backfilled.
- **A title never grants a role.** The title and the role are two columns; `onboarding_is_manager_role` is unchanged and reads the role
  only. A title sent with any other role is refused, so "HR" typed as a title makes an employee called HR, with no membership. The list,
  the review page and Lira's card show which app next to the title. Who may invite managers is unchanged (owner and super admin).
- **Checks on the title**, the same in the form (`src/lib/invite-job-title.ts`), the function, a table check and the email sender, tested
  on one fixture (`fixtures/people/invite-job-titles.json`): 60 characters; Latin letters with the Yoruba, Igbo and Hausa ones, digits and
  `& / , ' ( ) . -`; no web address (a dot must be followed by a space or the end); at most 4 digits; look-alike letters, invisible
  characters and stacked marks refused; full-width letters turned into plain ones before the check.
- **Fixed once sent.** `onboarding_invites_guard` holds `job_title` with the role (MLSO8, every database role). Approval writes the invite's
  title on the employee; a title in the submission is ignored.
- **Lira.** The invite card takes `staff` with a title, or `supervisor`; managers are still refused when the card is made and at Confirm.
  Send again also covers old Guard and Cleaner invites. New fixture rows 8 and 9 in `fixtures/lira/worker-invites.md`; no live model run.
- **Functions.** New: `private.invite_job_title_clean`, `private.invite_job_title_ok`. Dropped and made again with a new signature:
  `create_self_onboarding_invite` (`p_job_title`, optional), `resend_self_onboarding_invite` and `self_onboarding_lookup` (return the title),
  each private and public, with the same grants, and `private.onboarding_job_title` (now role and title). Restated:
  `private.onboarding_invites_guard`. One expression replaced in place: `private.approve_self_onboarding`.
- **Checked and unchanged:** worker sign-in, imports, the support desk, crew and clock-in logic, sample setups, certificates and the data
  export never read the invite's role.

Claude defaults under the owner's delegation, 22 Dec 2026:

1. 60 characters, against 120 on the employee page, because the title is in an email to someone new.
2. The dot rule also refuses "Asst.Manager"; "Asst. Manager" is fine.
3. Crew supervisor and the manager roles keep their fixed titles; the employee page can change a title after approval, as before.
4. Guard and Cleaner are no longer in the form or offered by Lira for a new invite; both are typed. The database still accepts them, so a
   page open during the deploy works.
5. The audit rows keep ids and the role only, as before; the title is on the invite.

**How to check it:** People > Onboard as the owner: nothing is chosen; invite a Cashier, open the link, send details, approve; the person
shows as Cashier. Type "Cashier paypal.co" as the title: refused, and what was typed stays. As HR: no manager app.

##### Review fixes

Independent security review of PR #269 (22 Dec 2026): no High or Medium, 3 Lows, fixed in the same migration.

- **L1, the email.** The typed title is no longer in our own sentence or the preview line. It has its own line: Job title (typed by the
  company): "Cashier". The join page does the same. Our own role names (HR, Supervisor) stay in the sentence. Titles with BVN, NIN, PIN,
  OTP, password or passcode as a whole word are refused, and so are web addresses split by spaces or spelled out ("paypal. com",
  "paypal.c om", "paypal dot com") with the endings com, net, org, ng, co, io, ly, biz or xyz. "Asst. co-ordinator" passes; "Asst. co
  manager" doesn't. App, site, info and it aren't on the list, because "Asst. site engineer" is an ordinary title.
- **L2, which app.** Lira's resend card has the App row, and every sentence about a typed title says the app: "Approved as HR (phone app)."
- **L3, look-alikes.** Letters past Latin-1 are listed one by one: Yoruba, Igbo and Hausa letters, macron vowels, n and m with tones, and the
  French ligature. Dotless i, the capital iota and the rest are refused. New cases are in the shared fixture.

### 12.3 Staff categories

**Customer sees:** an optional "Category" on each person: full time, part time, intern, corps member, volunteer, consultant, board.
The screen says: "This label doesn't change pay, tax, pension, leave or probation."

**What changes**
- Migration `..._worker_categories.sql`: `workers.category` (fixed list). The 4 employment types stay and still drive the rules.
- Add to the person form, people import and export, list filters, invite approval.
- Write adviser questions into `docs/RULES_NIGERIA.md`: tax, pension, NSITF, ITF, minimum wage and leave for interns, corps members,
  volunteers, consultants and part-time staff. Today part-time monthly pay is compared with the full minimum wage.

**Risks:** someone assumes "intern" means no pension. The on-screen sentence addresses it.

**Tests and done when:** a test shows a pay run is identical before and after adding categories. **Reviews:** standard.
**Size:** small. **Needs:** nothing.

##### What 12.3 built

Branch `slice/12-3-staff-categories`, migration `20261229110000_worker_categories.sql`.

- **The column.** `workers.category`, a new enum `worker_category` (full_time, part_time, intern, corps_member, volunteer, consultant,
  board), empty for everyone. Index `workers_category_idx` on (organisation_id, category) where it is set, for 12.9.
- **A label only.** Nothing in payroll, leave, probation or offboarding reads it. `tests/rls/worker-categories.test.ts` runs 8 people
  (monthly, daily, hourly, a joiner, one under the full minimum wage) through the real engine, gives everyone a category, and works the
  run out again: payslips, lines, traces, warnings, totals and the inputs' fingerprint are the same to the kobo. Categories changed
  while the run waits for approval don't stop it either.
- **On screen.** "Category (optional)" on Add employee, Edit employee and the approval of someone's own details, with "This label doesn't
  change pay, tax, pension, leave or probation." The person's page shows it when set, with the same sentence.
- **Filters.** People and Timesheets gain "Category" with "No category" (`?category=`), once anyone in the list has one. The bulk
  actions and the export follow the filter as they do the others.
- **Import and export.** The template has a 33rd, last column, `staff_category`, never required: older files import as before. "Part
  time", "part-time" and "part_time" all work. An unknown value holds the row, with "Leave category blank" as the one-click fix. The
  People export has "Category" after "Employment type".
- **Who.** The same people as the job title: owner, super admin, admin and HR change it; a line manager reads it for their own people
  (`my_reportees`). The People area guard and row-level security cover it unchanged. Every change is in the audit log, before and after.
- **Functions.** `public.create_worker` restated with one more column; `private.my_reportees` and `public.my_reportees` made again with
  one more result column; `private.approve_self_onboarding` patched by one line. No new function and no new refusal code.
- **Adviser questions** are in docs/RULES_NIGERIA.md "Staff categories (slice 12.3)". No rule was added.

**Claude defaults** (under the owner's delegation, 22 Dec 2026)
1. "Board" reads "Board member" on screen; an import accepts both.
2. The import column is `staff_category`, not `category`: a company file with its own `category` column has it ignored, as before.
3. The filter appears only once someone has a category, so a company that doesn't use them sees no change there.
4. Lira doesn't offer it: its employee cards don't show or change a category.
5. The worker app doesn't show it. A person's own data copy includes it.
6. HR could set a category on their own record, as with their job title, because it decided nothing. **12.9 refuses this** on every route
   (MLTG6), because a category can now switch attendance.
7. No bulk action to set it for many people; the form, the import and invite approval do.

**Merge order.** 13.1, 12.2, 12.3, 12.6, 12.1. 12.2 also changes invite approval, by replacing a different line of the live function, so the
two patches don't touch each other.

**Review fixes** (22 Dec 2026; no High or Medium, 5 Low)
- L1: the test that nothing reads the category now looks for any use of the word in payroll, leave, probation, offboarding and
  timesheet code, with the known unrelated uses named, and for a person's category in billing and revenue. A missing path fails it.
  A database test lists every function that touches both `workers` and a category.
- L2: a test follows `staff_category` from the file to the commit payload, and its absence to an empty category.
- L3: the help page says pay details and the employment type still decide pay, tax, pension, leave and probation.
- L4: the on-screen sentence now names pension too.
- L5: adviser questions 5, 7 and 12 corrected, and a test comment.

**How to check.** People > Add employee: choose a category and read the sentence. Filter People by it, then "No category". Edit the
person and clear it. Import a file with and without the last column. Open the audit log for the change.

### 12.4 People not paid through payroll

**Customer sees:** on a person, "Not paid through Metalira", from a pay cycle, with a reason. The pay run lists them by name
("2 people not paid here") so the approver sees who was left out. Example: a volunteer no longer blocks the run.

**What changes**
- Migration `..._pay_exclusions.sql`: `worker_pay_exclusions` (person, from and to as pay cycle starts, reason, who). Owner and HR only,
  never on one's own record. Restate `private.payroll_run_inputs`; approval re-checks it has not changed since the run was worked out.
- App: person page, run page, payroll readiness, Home counts, worker pay estimate.
- Warn, don't hide, when a person has approved days or approved leave in the cycle.
- Existing companies: nobody is excluded.

**Risks:** someone is left unpaid by mistake, or removed from pay dishonestly. The named list on the run, the two-person approval and the
audit row are the controls.

**Tests and done when:** database and unit tests for start, end, own record, a late change before approval; golden pay fixtures unchanged.

**Reviews:** money and security. **Size:** medium. **Needs:** nothing, but don't build at the same time as 12.7 (same function).

##### What 12.4 built

Branch `slice/12-4-pay-exclusions`, migration `20261231110000_pay_exclusions.sql`.

- **On a person.** "Paid through Metalira" on their page (owner, super admin, HR and Finance with Payroll shown) says whether pay runs
  include them, since when and why, with the history. The owner, a super admin or HR changes it from a pay cycle, with a reason, after a
  preview that says what the company settles itself and what stays owed here.
- **Kept as dated versions.** `worker_pay_exclusions` is insert-only: from a pay cycle's first day the newest version decides
  (`private.pay_excluded`). Only `set_worker_pay_exclusion` writes it: a trusted session, owner, super admin or HR with Payroll shown,
  never one's own record (MLPOW, a linked manager login included), never through Lira (MLNP0). Owner, HR and Finance read it; admins read
  neither it nor its audit rows. CR.4 area row, truncate guard, 9.2 deletion bypass, isolation registry; a company's export and a person's
  copy both hold it.
- **On a run.** `private.payroll_run_inputs` leaves the person out and lists them in `excluded` (a key that is only there when somebody is
  left out, so every other company's inputs and hash are the same as before). Every step of the run page, the prepare, recalculate, submit
  and approve previews name them with the reason. Someone with approved days, approved leave or earlier days still owed is also a warning
  HR acknowledges ("Not paid here, but has days or leave"): the cycle's own days and leave are the company's to pay, earlier days stay
  owed here. Their own open days never hold the run up.
- **Back on a run.** "Paid here again" names whoever the last approved run left out, since when, why and who said so, with the earlier
  days this run pays and any cycle only a missed-worker run still pays (`payroll_brought_back`), on the run page, the previews and as a
  warning.
- **Approval.** The list is part of the hash the approver's server checks, and the database refuses on its own too: a change written after
  the run was worked out, or a payslip for someone left out, refuses submitting (MLPRD) and approving (MLPRF). At approval the names left
  out are kept in the audit log (`payroll.run_left_out`). An approved run goes on showing the list as it stood then, with the days, kept on the run (`payroll_runs.left_out`).
- **When it can start.** Never in a cycle whose regular run, or a later one, is submitted, approved or released (MLNP3); not while an
  off-cycle run (MLNP5) or items on the draft (MLNP6) hold them. It marks the drafts it reaches as needing recalculation.

| Case | What happens |
| --- | --- |
| Final pay, missed-worker and other off-cycle runs | Refused for that cycle until they are paid here again (MLNP7, on the run's people, its items and its payslips) |
| Reversals | Unchanged: a reversal copies what was paid |
| Days worked while left out | What the approved run did decides (see "Review fixes"): never arrears here, even after a backdated return. A missed-worker run for that cycle pays them here; too late for one, a one-off payment, then marked settled |
| Days from cycles they were paid here in, approved late | Stay owed here, are said on every run, and are paid on the first run after they are paid here again. A run reaches 400 days back, as for everyone; older days stay listed until marked settled |
| Loans and recurring items | Pause, and pick up at the next instalment when they are paid here again, on a draft already made too |
| PAYE for the year | Worked out from pay recorded here only. Outside pay before their first payslip here in the year goes in as an opening balance. Outside pay **after** they were already paid here that year can't be recorded yet (an opening balance is refused, MLYA3): the run warns by name that PAYE may be too low. **Confirm with an adviser** |
| Starting or ending mid-cycle | Whole cycles only |
| Rotation deduction | None: there is no payslip to take it from |
| ITF and pension headcount | Still counted. NSITF and ITF amounts come from payslips only. **Confirm with an adviser** |
| Minimum wage | Not checked for them. **Confirm with an adviser** |
| Labour cost and margins | No cost for their days: the existing note "1 person's open pay couldn't be estimated, so labour may be short" covers them |
| Worker app pay estimate | "Your company pays you outside this app for this cycle. Ask HR about your pay." Never the reason |
| Readiness, checklists, Home | They need no pay rate, bank details or RSA PIN here, and aren't in those counts |
| Lira | Reads leave them out; the readiness read names them, never the reason. Changing it isn't offered |

**Claude defaults under the owner's delegation, 22 Dec 2026**
1. The newest change wins from its date on, whatever an older one said about a later cycle.
2. Ending may go back into cycles already paid, so a mistake can be put right with a missed-worker run. Starting may not. Ending waits
   while a run that leaves them out is waiting for approval (MLNP3): it is returned to HR first.
3. Whoever changed who a run pays, compared with the last approved run that listed the person, counts as someone who changed it, so they
   can't approve it; likewise who recorded pay settled outside since the last approved run. Someone who takes their own change back is
   clear again. An approved run keeps to what was written by its approval.
4. A change may be up to a year back or ahead.
5. The reason (3 to 300 characters, no long numbers or links) is shown to the owner, HR and Finance only.
6. It is allowed while the company's subscription is read-only: it takes no money and makes no new run.
7. Someone who has left can still be marked, up to the cycle that holds their last day.
8. If the company moves its pay day, a version is read by its date: it counts from the first cycle that starts on or after it.

##### Review fixes (12.4)

Money and security reviews of PR #271 (1 High, 5 Medium, 13 Low), fixed 22 Dec 2026 in the same migration. The defaults here are Claude
defaults under the owner's delegation.

**One rule for late days** (money H1, M2; security M1), in `private.pay_day_left_out`: what an approved run did decides, never today's
versions or today's pay calendar. The approved regular run whose period covers the day either paid the person or left them out, as it
stood when it was approved.
- It left them out: the day was settled outside and is never arrears, whatever is said later. A missed-worker run for the cycle pays it
  here; once that is approved, a day approved later follows the normal rules.
- It paid them: a day approved late stays owed here. The start preview, the run and the warning say so and say not to pay it outside; the
  return preview says how many days go on the next run.
- If the pay calendar moved and two approved runs cover a day, the earlier one decides.

**A return is never quiet** (security M1, money L4). The run, submit and approve previews and the run page name who is paid here again,
since when, why and who said so. The warning "Paid here again" also names each returned cycle no payslip has paid, and comes back on every
run until a missed-worker run is approved or the cycle is marked settled outside (second round, below).

**Money**
- M1: the app no longer says an opening balance fixes a gap in the middle of the tax year. The previews and a new warning ("Paid elsewhere
  in the middle of the tax year: check PAYE") say it can't be recorded yet. The question is in docs/RULES_NIGERIA.md; no rule is invented.
- M3: a return onto a draft made without them puts back what `create_payroll_run` would have given them: the items of the cycle's reversed
  run and the next instalment of each running loan or recurring item, each once. The preview says how many.
- M4: the person page offers both changes whenever any cycle from a year back to a year ahead is paid outside, and a return can start from
  any of those cycles.
- L1 exact refusal codes with otherwise valid calls (MLNP5; MLNP7 on an item, an off-cycle run and a payslip). L2 everyone else's payslips
  and lines are the same to the kobo before and after someone is left out; two-connection tests both ways. L3 the preview names a planned
  change the new one cancels. L5 the audit row and the screen use one list (an approved run's is kept on the run: third round).
  L6 the start preview says when a deduction is still being recovered and that an old overpayment may be written off.

**Security**
- L1 and L2: who counts as having changed a run (default 3; narrowed again in the second round, N2). One
  owner and one Finance person can still finish a run (tested to release).
- L3 the reason refuses invisible and direction characters, in the database and the form. L4 a Lira card shows names and day counts in one
  short row each, never the reasons. L5 the guards fire whatever the session's replication role. L7 tests for a custom role that hides
  Payroll, a record linked in the past, a super admin, and the two-connection race.
- L6, follow-up, no change here: MLNP0 (like MLMCD, MLDX0 and MLPA0) reads a setting that real Lira cards don't set; they carry a request
  header. No Lira card offers this change, so nothing reaches it today. One shared check for every "never through Lira" refusal is a slice
  of its own.

**Second round** (22 Dec 2026: no High, 6 Medium, 7 Low), fixed in the same migration.

One record does most of it. `worker_pay_settlements` is insert-only and says, with a reason, that named owed days or a whole returned
cycle were settled outside Metalira. `settle_worker_pay` alone writes it, with the roles and refusals of "Not paid through Metalira"
(own record MLPOW, Lira MLNP0, no hidden characters); another record undoes it. Nothing owed and no returned cycle leaves a list until it
is paid or settled.
- N-M1: arrears skip a settled day until its record is undone. Owed days are listed however old. A run reaches 400 days back, so older ones are said apart,
  with what to do: outside, or a one-off payment in a cycle they are paid here in, then settled.
- N-M2: a settled cycle refuses a missed-worker, final-pay or regular run for it (MLNP9) until undone, and its reminders stop. The next
  run names every such record, or undoing, to the approver with why and by whom, and submitting or approving refuses one written after
  the run was worked out. Someone can be returned from a cycle an approved run left them out of even after the pay calendar moved. A
  missed-worker run that is reversed puts the cycle back on the list and can be made again. **Not done here, see "Proposed next".**
- N-M3: a returned cycle is listed whatever the person's state today, in the stop preview too, under "Still to settle".
- N1: an approved run's list is the one kept on the run at its approval (third round), never the audit log. `log_audit`,
  restated, refuses `payroll.run_left_out`, `payroll.exclusion_*` and `payroll.settlement_*` from anyone.
- N2: `private.pay_change_authors`. A change counts only for a run that concerns the person, and only when it differs from what the last
  approved run did; taking it back clears its author, and someone else can then make it. When a change would leave nobody who can
  approve, the preview says so and needs a tick; the database refuses it without (MLNPA). Two owners, and an owner with a Finance person
  who was HR, are both tested through to approval.
- N3: a missed-worker or final-pay run for a cycle the approved run left someone out of says who set that, when and why, in the prepare,
  submit and approve previews, on the run page and as a warning HR acknowledges (`was_paid_outside`).
- Lows: N4 and N-L3 the instalment series are locked in series order before they are read; N-L1 a day two approved cycles share is counted
  once, in the earlier; N-L2 a leaver back only for owed days is named; N-L5 the overpayment limit in the stop preview comes from the
  rule set in force; N5 and N-L4 the missing tests.

**Proposed next, as its own slice (cut from this one).** A missed-worker run still needs a pay date at most 45 days after its cycle, a
cycle the pay calendar still has, and no payslip that already paid one of its days. Lifting those means restating, for every company, how
runs are created and dated and four of the reads they are worked out from. Until then the screens say when a missed-worker run is no
longer possible and what to do: pay it as a one-off payment (any later pay date, PAYE by that date as now), then mark the cycle settled.
A one-off payment is typed in by hand and NSITF isn't worked out on it: docs/RULES_NIGERIA.md, question 5.

**Third round** (22 Dec 2026: no High, 1 Medium, 8 Low), fixed in the same migration.
- M1: a settled day was paid again by a run that covers its own cycle (a regular run reversed and made again, or a missed-worker run).
  Now a regular, final-pay or missed-worker run refuses a person with a settled day in its cycle, as it does for a settled cycle
  (`private.pay_settled_in`, MLNP9). Days aren't left out one by one: a monthly salary doesn't come from its days, and they count towards
  the weekly off day.
- The refusal names the person before anything is saved (`pay_settled_people`, the preview, preparing and recalculating) and gives both
  ways on: paid outside, leave them out of that cycle; not paid outside, undo the record.
- A missed-worker or final-pay run shows its own people's settlement records, undone ones too, and everyone who undid one for the run's
  own cycle counts as having changed the run, so they can't approve it. The same holds for a regular run made again. Submitting and
  approving such a run is refused when a record for its people was written after it was worked out.
- Undoing a record warns, with the "nobody could approve" tick (MLNPA), when the run that would then pay the person has no approver left:
  the check looks at the record's own cycle, whether its run is made yet or not.
- An approved run's list is kept on the run at approval, so a corrected leaving date or a later record can't change it. "Paid here again"
  on an approved run says that its days and cycles are as they stand today.
- The owed-days form starts with no day ticked. The words about a one-off payment say to choose a cycle they are paid here in. Reversing
  a run names its people with pay marked settled, to undo the record if this run was what paid it: nothing links the two.

**Known limits:** moving the pay calendar so that two cycles overlap pays the shared days in both for everyone, as before 12.4. When only
part of a cycle was paid outside and its run is made again, the person is left out of the whole cycle and the rest is a one-off payment.
The owed-days read (`private.pay_owed_days`) has no lower date on purpose, because old days stay listed; it runs over the past days of each
person ever left out, which is fine for a few people and should be batched if a company marks hundreds.

**How to check:** as HR, open a person, "Paid through Metalira", choose "Stop paying them here" from the current cycle, preview and save.
Prepare the run: "1 person not paid here" shows on every step with the reason, and they have no payslip. Submit it, then open the person
again: starting it for that cycle is refused.

### 12.5 Your own words

**Customer sees:** Settings > Company > Words. "What do you call your premises?" Office, Branch, Outlet, Plant, Facility.
"What do you call your people?" Employees, Staff, Workers. A retailer then reads "Add your first outlet".

**What changes**
- Migration `..._place_words.sql`: `organisations.place_word` and `people_word`, from fixed lists (not free text, because these words
  reach emails and Lira). Owner and admin.
- One helper for the words. First version covers menu, page titles, buttons, empty screens, Home, checklist, main phone-app screens
  and Lira's instructions.
- Not in the first version: refusal messages, help pages, emails, PDFs, legal notices.
- Client organisations keep "site" and "client". Organisations with no clients see their premises word instead of "site".
- Existing companies keep today's words.

**Risks:** a half-renamed app looks careless. A screen-by-screen check list is part of the pull request.

**Tests and done when:** unit tests for the helper; a test that fails when a covered screen writes the word directly; e2e as a shop.

**Reviews:** standard. **Size:** large. **Needs:** 12.0, 12.1. Build after 12.2 and 12.6 to avoid clashes.

##### What 12.5 built

Branch `slice/12-5-own-words`, migration `20261231100000_place_words.sql` (two columns, `set_company_words` and its private twin; no
existing function redefined, nothing filled in on any stored row, so every existing company reads what it read before).

- **The setting.** Settings > Company > Words: premises (Office, Branch, Outlet, Plant, Facility) and people (Employees, Staff,
  Workers), or "The app's own words", which is where every company starts. An owner, a super admin or an admin whose role shows
  Settings; audited as `company.words_changed`; never Lira (MLWO0); never over the Data API.
- **One helper, `src/lib/words.ts`.** A screen writes a sentence with the word in braces and passes it through `say`:
  `say("Add your first {branch}")`, `` say`${n} {sites}` ``. It gives one, many, a capital, "a" or "an", and the form before another word
  (`{an employee|adj} record`). With no word chosen the braces come off, so today's text is exactly what is left. Slice 13.3 can add a
  word with one line in `FORMS`.
- **Client sites stay "sites".** `{site}` follows the company's word only while Clients and billing is off. A company with both
  keeps "site" for its clients' and reads its own word for its own places ("Your plants", "Issue to a site or plant").
- **What follows the words:** the menu and tabs, page titles (browser tab too), buttons, empty screens, Home with "Needs you today",
  the setup checklists, Settings' cards, the manager screens and the phone app's Home, Clock, Hours, Me, My team and crew screens.
- **Lira.** One line is added to its instructions, only once a word is chosen: use the company's word, and take office, branch,
  outlet, shop, plant, facility and site (and worker, employee and staff) as the same thing when a person types them.
- **Never another company's words.** They are read for the signed-in company inside each page's own Suspense boundary, next to its
  data; nothing is kept between requests, and the offline screens keep the app's words. If the read fails, the page shows the app's
  words.
- **The guard.** `tests/unit/words/covered-screens.test.ts` reads every covered file and fails when one writes a word outside `say`. A
  new screen is covered from the start; a file or phrase that must keep the app's words needs a row with its reason.

**Left with the app's words in this version:** refusals, help pages, emails, PDFs and legal notices (as planned); the subscription
page (what the plan charges for); payroll rules (the law's words); the first-day questions and the older setup steps (before a company
has chosen); the offline incident and checkpoint screens; choices, reasons and flags that screens share with Lira and emails
(timesheet flags such as "Outside the site", the roster publish summary, bulk mapping's preview, role names);
Lira's own cards.

**Claude defaults under the owner's delegation (22 Dec 2026):**
1. A suggestion by kind of organisation (shop: outlet, staff; factory: plant, workers; charity and office: office, staff). It is offered
   with one button and never set. Companies that work for clients get none.
2. The checklist links to Words only while Clients and billing is off and nothing is chosen.
3. Super admins can change the words, as they can the rest of Settings.
4. Names stay names: worker app, staff ID, Head office, "On site".
5. "Pay staff" in the menu follows the people word ("Pay workers").
6. One person called "staff" is "a staff member".
7. A client's page may write "site" plainly: it is always a client's site there.

**How to check:** as a shop with Clients and billing off, Settings > Company > Words > "Use these words". Then the menu, Home,
Settings > Your outlets, People > Add staff member, and the phone app's Me page. Choose "The app's own words" and everything reads as
before. Repeat at 390px.

**Tests:** `tests/unit/words/words.test.ts`, `tests/unit/words/covered-screens.test.ts`, `tests/rls/company-words.test.ts`,
`tests/unit/words/provider.test.ts`, `tests/e2e/own-words.spec.ts` (a shop, a security company that sees no change, and a person who
switches between two companies, at 390px and 1440px).

**Review fixes (22 Dec 2026; no High, 3 Medium, 8 Low):**
- **M1.** Only the word the person changed is saved: in `set_company_words` null leaves a word as it is and `'default'` goes back to
  the app's own (same migration, same signature). The form belongs to one company, so after a switch it shows the other company's
  words, and it takes new values when the page comes back with some.
- **M2.** The top bar's site filter and search have their own slot, Suspense boundary and provider (`TopBarFiltersSlot`); the static
  layout still reads no session. `provider.test.ts` follows every page's and layout's imports and fails when a component that says
  the words can render outside a provider.
- **M3.** The import page names the file's real columns ("site", "staff category"). No new names are accepted for `site`: a file with
  a bank "Branch" column, or with both "Site" and "Outlet", imports today and would be refused as a duplicate or read wrongly.
  Costs, Stores, the roster's suggestions and the other shared labels go through `labelInWords` (`src/lib/label-words.ts`); Lira,
  emails and the database keep the plain text.
- **L1, L2.** "Staff it on a plan" is a verb and stays; the bank file example reads "Bank changes for two workers ended their hold".
- **L3.** The guard also reads one word on its own (`n === 1 ? "site" : "sites"`) and text beside a bracket, and every shared label map
  a covered screen prints must go through `labelInWords` or be listed with its reason.
- **L4.** A company that works for clients is offered no suggestion, whatever its kind.
- **L5.** The notes shown after saving follow the words (`noteInWords`; if the words can't be read it says the app's own). Refusals still
  don't. Never write an awaited call as a template tag: the production build drops its brackets and the action fails after saving. The
  guard test refuses it.
- **L6.** Settings > Overhead can't be opened while Clients and billing is off (Revenue closes with it), so "client sites" is right there.
- **L7.** A test that a signed-out caller is refused (42501). **L8.** The test no longer builds a pattern from a path (CodeQL).

### 12.6 Department levels

**Customer sees:** a department can sit under another (Operations > Warehouse > Dispatch), 3 levels at most. Filtering by "Operations"
includes everything under it. People lists show department and branch side by side.

**What changes**
- Migration `..._department_levels.sql`: `departments.parent_id`, same company only, no loops.
- Settings > Departments as a tree; People and Timesheets filters; bulk actions; export; Lira's team filter.
- No new permissions. A department head gains no access. Limiting a manager to one branch is wave 4.

**Tests and done when:** loops and a fourth level are refused; filters include sub-departments.

**Reviews:** standard. **Size:** medium. **Needs:** nothing.

##### What 12.6 built

Branch `slice/12-6-department-levels`, migration `20261229120000_department_levels.sql` (one column, two triggers, one read; no
existing function redefined, nothing changed on any stored row, so a company with a flat list sees the same departments).

- **The rule, in the database.** `departments.parent_id` points at a department of the same company (composite foreign key). A
  trigger that always fires (`private.departments_check_levels`) refuses a loop (MLDL1) and a fourth level (MLDL2) for every writer,
  the secret key included. It counts what sits above the new place and what moves along underneath. One lock per company makes a
  second move wait for the first, so two people moving departments at once can't make a loop or a fourth level between them.
- **One reusable read.** `department_subtree(organisation, department)`: the department and everything under it, as the caller
  (`private.department_subtree` for SQL; 12.9 uses the same one). In the app, `src/lib/departments.ts` holds the paths, the tree
  order, "is in or under" and the choices for "Sits under".
- **Settings > Departments** is a tree with "Sits under" on both forms. It never offers the department itself, one under it, or a
  place that would go past 3 levels.
- **Filters.** Choosing "Operations" on People or Timesheets includes everyone underneath; the options read
  "Operations > Warehouse". "All matching" bulk actions and the export use the same filter. A line manager still only ever reaches
  their own reportees, and is offered only the departments they are in and the ones above those.
- **People lists** show department and site side by side, with "under Operations" below a department that has levels.
- **Export** writes the full path in Department. **Import** accepts a path ("Operations > Warehouse") for a department that exists,
  so an export can be brought back; a path that doesn't match is held with a suggestion.
- **Lira.** The bulk cards' "from department" and the timesheet card's team include sub-departments. Moving a department stays on
  screen: the department cards refuse it and say where to do it.
- **No new permission.** Moving is open to exactly the people who could already edit departments. `head_worker_id` is read only to
  show the head's name (People, Settings, Lira's department card); no policy or function decides access from it, and a test makes
  someone head of a department and of one above it and checks that nothing opens.

**Claude defaults under the owner's delegation (21 Dec 2026):**
1. A department with others under it can't be deleted: move them first (as one with people in it already can't be). Departments have no
   archived state, and Settings has no delete button.
2. Department names stay unique in the company, so two branches can't each have a "Warehouse". Import still matches by name.
3. An import never creates levels or moves a department; a new name starts at the top.
4. The department tiles on People count everyone underneath; Settings shows both numbers.
5. Leave's export and the worker app keep the department's own name.
6. "No department" still means nobody chose one.

**How to check:** Settings > Departments, put Warehouse under Operations, then People and filter by Operations. Try to put Operations
under Warehouse: it isn't offered. Repeat at 390px.

**Tests:** `tests/rls/department-levels.test.ts` (loops, levels, both writers, two connections, deleting, the read, filters, heads),
`tests/unit/people/department-levels.test.ts`, `tests/unit/lira/fill-team.test.ts` and new cases beside the filters, export, import, department and card tests,
`tests/e2e/department-levels.spec.ts` (390px and 1440px).

**Review fixes (22 Dec 2026).** Independent review of PR #268: no High or Medium, five Lows, all fixed. No migration change.
- **L1.** Lira's fill, strictly clean, bulk people and end-employment cards name what is included: "Operations and 2 departments
  under it".
- **L2.** The timesheet cards read a team page by page (`readAllPages`), so a team over 1,000 people is no longer cut short.
- **L3.** Settings > Departments saves only while the department is as the form showed it. After someone else's change it answers
  "This department changed. Reload." The check is part of the write.
- **L4.** A team can be named by its path ("Operations > Warehouse"), as on the People cards.
- **L5.** An import takes the exact name first (case ignored). A name that fits several departments once punctuation is ignored
  ("R.D." with both "R&D" and "RD") is held, with their paths.

### 12.7 Rotas at your own premises drive pay (the riskiest slice)

**Customer sees:** on each office, "How do working days count here?" **Usual days** (today, the default) or **The rota**.

Example. A shop assistant's usual days are Monday to Friday; this week their rota is Wednesday to Sunday.
- Usual days (today): Saturday and Sunday are off days, so each pays one extra shift on top of salary.
- The rota: Wednesday to Sunday are their normal days, with no extra. If they also come in on Monday, that is extra.

**Design options**

| Option | What it does | Verdict |
|---|---|---|
| A | A switch on each office, dated, from the next pay cycle, off by default | **Recommended.** A factory can have its floor on rota and its admin block on usual days |
| B | One switch for the whole company | Simpler, but can't mix |
| C | Treat offices like client sites for everyone | No. It changes existing companies' pay |
| D | A switch on each person | No. Too much to keep right |

**Effect when "The rota" is on** (the same rules client-site staff have today)

| Item | What happens |
|---|---|
| Full-month salary | No change |
| Joiners and leavers | Salary is shared over rota days, not usual days |
| Unpaid leave | Deducted per rota day. This also matches how leave is already counted |
| Off day worked | Extra shift pay when the day is not on the rota |
| 6th shift in a week | Extra off-day pay when shift days pass the company's 5, even if the rota averages out |
| Public holiday | No change: unworked rostered holiday keeps full pay; worked pays holiday rate |
| Overtime | No change: only past the end of the shift |
| Daily and hourly staff | No change: paid by days and hours |
| Days after the person's last rostered shift | Fall back to usual days, so the run warns when the rota stops before the cycle ends |
| Rotation deduction (unapproved days off) | **Stays off at offices in this version**, even with the company's contract clause confirmed |

**Not confirmed, needs an adviser before a real company switches it on:** rest days and limits on hours for long or night shifts;
whether the extra 6th-shift rule suits 12-hour rotas; the fixed 8-hour off-day payment for someone on 12-hour shifts; the rotation
deduction at own premises (it is lawful only with a contract clause, and was confirmed for rotations, not for offices).

**What changes**
- Migration `..._office_rota_pay.sql`: `office_pay_rules` (office, follows rota, from a pay cycle start, who), insert-only.
  `set_office_pay_rule` for owner and HR; refused for a cycle with a run in review, approved or released.
- Restate `private.on_office_day`, `private.payroll_run_inputs` and `private.payroll_rotation_days`. The inputs must carry 2 lists:
  office days paid on usual days, and all office days (so the rotation deduction stays off). Today one list does both jobs
  (`src/lib/payroll/earnings.ts`, `rotationAbsence`); changing only one function would switch the deduction on by accident.
- Screens: the office page; before saving, show the money difference on the last posted cycle (reuse slice 11.12); run page warnings;
  payslip trace; worker pay estimate follows. Lira can explain it but not change it.
- Existing companies and new offices: off. No pay changes until someone switches it.

**Risks:** wrong pay. Arrears that cross the switch date and people who move between a client site and an office are the hard cases.

**Tests and done when:** every existing payroll fixture gives the same kobo with the switch off. New fixtures: joiner, leaver, unpaid
leave on a weekend, off day worked, 6 shifts, holiday, arrears across the switch, a mover, rotation not deducted. Done when those pass,
the money review is addressed and the owner has checked the worked examples.

**Reviews:** money (required) and security. **Size:** large. **Needs:** 12.4 merged first (same function).

##### What 12.7 built

Branch `slice/12-7-rota-pay` (from 12.9), migration `20270105100000_office_rota_pay.sql`. **The owner checked
`docs/examples/rota-pay-examples.md` and answered "Go with recommended rota" (22 Dec 2026):** 12 worked naira examples, every figure from the payroll engine and pinned by
`tests/unit/payroll/rota-pay-examples.test.ts`. `tests/rls/office-rota-examples.test.ts` seeds each person in the database and checks that
the real payroll read gives the same pay and the same warnings, so the examples' helper can't drift from it.

**Off by default.** No row means the usual days. The payroll read adds a key only to someone based at a place on the rota, so every other
run keeps the same inputs, fingerprint and pay. The existing payroll fixtures and database payroll tests pass unchanged.

**Migration**
- `office_pay_rules`: insert-only dated versions (place, "usual" or "rota", from a pay cycle's first day, who). The newest version from a day
  or before holds that day. RLS (owner, super admin, admin, HR, Finance, ops manager read, with Payroll or Settings shown), CR.4 area
  Payroll to write, truncate guard, 9.2's deletion bypass, one `office_pay_rule.set` audit row each.
- `set_office_pay_rule`: owner, super admin or HR with Payroll shown; never through Lira (`private.from_lira_card()`), never at a place one
  is based at now or later. From this pay cycle up to a year ahead; past cycles never. Refused while a run it would change is in review,
  approved or released. Drafts it reaches must be recalculated. A dry run says who is based there, who has no shift, which planned change
  it replaces, and whether anyone could still approve.
- `office_rota_what_if`: the place on the rota for one past cycle, for the cost preview. Reads only.
- **Restated,** each by replacing named lines of the live function (marked "12.7"; the migration stops if a line isn't there the expected
  number of times): `payroll_run_inputs` (`rota_days` for each person and place, and week counts that leave out only office days on the
  usual days), `approve_payroll_run` (refused when a rule was set, or someone moved to or from such a place, after the figures were read or in the ten seconds before, as 12.9 does),
  `payroll_anomaly_severity` and `pay_change_authors` (whoever set the rule can't approve the first run it decides, 12.4's rule).
- **Not restated:** `private.on_office_day` and `payroll_rotation_days`. The plan named them, but changing them would have switched the
  rotation deduction on at offices. `office_days` keeps every office day, and `rota_days` says which of them count on the rota.
- Refusals: MLOR0 Lira; MLOR1 history; MLOR2 place, date or Shifts off; MLOR3 a run in the way; MLOR4 no change; MLOR5 based there; MLOR6
  nobody could approve afterwards (tick to go on); MLOR7 one's own move to or from a place on the rota. MLPOW is one's own shift there.

**Engine** (`officeCalendar` in `src/lib/payroll/inputs.ts`, `earnings.ts`). One list says which office days count on the usual days, another
which count on the rota, and a third is every day at the company's own premises: the rotation deduction reads only the third, so it stays off
there. Someone who doesn't clock in (12.9) is on their usual days whatever the rota says. Someone left out (12.4) isn't in the read at all.

| Case | What happens |
|---|---|
| Never on the rota | Usual days, no warning |
| After their last shift there | Usual days. Warning "rota ends early" only when those days decide pay: worked, part of the cycle paid, or leave taken off |
| On the rota before, but nothing planned in this pay cycle | Usual days, warning to acknowledge. Never a block |
| Put on "Use usual days" for the cycle | Usual days, no rota warning, shown to the approver |
| Clocks in with no shift on a rota day off | Paid as off-day work, warning with the days |
| Missed shift | Flagged as today. Never deducted |
| Moves between a client's site and such a place | Both parts on the rota |
| A day from before the switch approved late | Paid by the usual days it was worked under |
| Week across the switch | Days before it don't count toward the 6th shift |

**Screens.** "How working days count" on each place in Settings > Your offices: what holds now, what is planned, the changes so far, and check
then confirm with the cost on the last released payroll (slice 11.12's comparison, the whole cycle). The pay run lists the places that follow
the rota, since when and who set it, for the preparer and the approver. The payslip's working says how many days the rota decided. The worker's
pay estimate follows, from the same read. Registry `payroll.set_office_pay_rule`, `agent: false`. Help: "Let the rota decide working days for pay".

**Claude defaults** (under the owner's delegation, 22 Dec 2026; the owner confirms or changes them with the examples)
1. The rule is the place's, by where someone is based that day, not where a single shift is.
2. From this pay cycle or later, always a cycle's first day; never half a cycle.
3. HR and super admins may set it, as well as the owner. Admins, Finance and ops managers see it.
4. Nobody sets it where they are based. Whoever set it can't approve the first run it decides that pays someone based there.
5. After the last shift the usual days count, with a warning. Someone never on the rota has no warning.
6. A day worked with no shift on a rota day off is paid as extra, with a warning to confirm. It doesn't stop the run.
7. The cost preview covers the whole last released cycle, whatever date was chosen, and leaves late days' week counts as they were.
8. Nobody adds, takes off or moves their own shift, or moves themselves to or from a place, where the rota decides pay: any role, any
   route. A shift taken off because leave was approved still goes through.
9. An approver who changed shifts there this cycle isn't blocked. The approve step says "You changed shifts at Ikeja shop in this cycle",
   and names the others who did.
10. "Use usual days for this person for this cycle": owner, super admin or HR with Payroll shown, with a reason, until the run is submitted.
    Whoever sets it can't approve that run. Taking it back is another row.
11. A cycle already approved is judged by the shifts there were when it was approved, so planning later ones never pays a day twice.
12. Moving between a client's site and a place on the rota: up to six days with no shift at the move are days off. With seven days or more to the
    next shift, or none planned, they stay on the usual days and the run asks.

**Review fixes (security and money reviews, 22 Dec 2026; no High in security, 3 High in money)**
- Security M1: trigger `shift_assignments_not_own` (always on) refuses one's own shift on a day the rota decides (MLPOW), so assigning,
  removing, copying, rotations and gap filling are all covered. Leave removals pass.
- Security M2: deferred triggers `worker_assignments_own_rota` compare, at the end of the transaction, which days from this cycle on follow
  the rota before and after (MLOR7). Unmapping, setting the rule and mapping again is caught at its last step; bulk mapping reports the row.
  The people import only maps new people, never an existing one.
- Security L1, L2: `office_pay_authors` compares with the rule the last approved run that paid someone based there followed. Setting it and
  putting it back leaves nobody out. An off-cycle run looks at its own people only.
- Security L3: `office_rota_editors`, default 9. L4 and money M1: the approval also refuses a shift added, moved or taken off since the
  figures were read (any date, because a later one moves where the rota ends) and a deleted mapping (`private.office_mapping_deletes`).
  L5: the run lists a rule in force on any of its days, and a missing table counts as none.
- Money H1: the examples work out each person's last shift from the case itself, and say whether the next cycle is planned.
- Money H3: `rota_pay_exceptions` (insert-only versions with a reason, RLS for owner, super admin, HR and Finance, CR.4 Payroll, truncate
  guard, 9.2 bypass, audit `rota_pay_exception.set`) and `set_rota_pay_exception` (MLOR0 Lira, MLPOW oneself, MLOR2, MLOR3 once submitted,
  MLOR4, MLOR6). Panel on the pay run. Registry `payroll.set_rota_pay_exception`, `agent: false`.
- Money M2: `office_rota_days` answers a row per pay cycle, an approved one as it stood at its approval. L1: "rota ends early" only when it
  matters. L2: the help says to plan the next cycle first.

- Money H2, leave approved before the rota is planned: 12.10's rule, at places on the rota too (`own_premises`). It applies from the first
  day the place follows the rota, whatever 12.10's own start date is (`private.leave_no_shift_applies`). Days that stay on the usual days
  (12.9, "Use usual days") are left out of it. A recorded rotation answers first, then a steady week, else the run asks and HR answers
  under "Leave days with no shift", or uses "Use usual days", which sits under it. A steady leave, or an answer that agrees with one, carries the rota to its last
  day; an answer the rule can't back up (the rota ended before that leave) decides its own day only, and such a day is asked about; a cycle that is all leave and all answered isn't "nothing planned". Client sites read exactly as 12.10 left them.

**Second security review (22 Dec 2026, no High or Medium), fixed in the same migration**
- L1: whoever takes back "Use usual days" that somebody else set can't approve the run either; taking back one's own bars nobody. The run
  lists it ("Put back on the rota by …").
- L2: a change for an earlier pay cycle bars its author from the run that is first to see it: set since the last approved run, or with
  days this run pays late.
- L3: the reason goes through 12.4's checks (`private.pay_change_start`, MLNP2): no links, long numbers or hidden characters.
- L4: nobody can type `on_leave` as the reason for a removed shift (MLRS0): it is approved leave's own mark, and payroll counts such a day
  as rostered.
- L5: `public.log_audit` refuses `office_pay_rule.set`, `rota_pay_exception.set` and 12.9's `attendance.set`.

**Money re-review (22 Dec 2026, no High), fixed in the same migration and the engine**
- M1: the examples say which one has the public holiday. No figure in them changed.
- M2: someone who moves between a client's site and a place on the rota (or between two such places) is paid as if they had moved
  between two clients. Each part's roster goes on to their next shift at the other place, so the days between are days off
  (`withMoves`, `src/lib/payroll/inputs.ts`). `private.rostered_next` reads the week after a pay cycle for a move at its end, as it stood
  when that cycle was approved. **Claude default under the owner's delegation, 22 Dec 2026:** with seven days or more to the next shift, or
  no later shift, nobody can tell, so those days stay on the usual days and the run asks ("Days with no shift planned", on both sides of
  the move). A move to or from a place on the usual days, or for someone who doesn't clock in, is exactly as HO.2 and 12.9 left it. An
  approval is refused when a shift, a move or a rule in that week changed after the figures were read. 62,000 made-up people moving either way are
  paid as between two clients or carry a warning (`tests/unit/payroll/rota-moves.test.ts` keeps 2,000 of them).
- L2: someone employed for under two weeks of the cycle there, with leave in it, gets a warning ("Under two weeks, with leave"): their
  pay can depend on which was planned first, the rota or the leave.

**Security last look (22 Dec 2026, two Lows), fixed in the same migration**
- L1: a refused approval names who and where when the rota or a move changed under the run (`office_rota_changes`), and a draft says to settle
  moves and the week after the cycle before submitting.
- L2: one's own shift is refused also when one was based at a place on the rota in the 7 days before it, or will be in the 7 days after.

**Slice 12.10 lands first.** This migration changes these of its functions, by named lines: `leave_no_shift_data` (one more parameter),
`leave_days_without_shift`, `leave_no_shift_json`, `leave_days_expected`, `leave_count_days`, `my_leave_calendar` and `answer_leave_days`.

**A later migration must keep** the lines marked "12.7" in those, `payroll_run_inputs`, `approve_payroll_run`, `payroll_anomaly_severity`,
`pay_change_authors`, `copy_last_week`, `bulk_map_workers`, `remove_assignment` and `public.log_audit`, and both always-on triggers.

**Known gap.** Rotation patterns can only name a client's posts (MLRT5), so nobody has a recorded rotation at the company's own premises. The rule reads one if there ever is one.

**Open for the owner**
1. Decided (owner, 22 Dec 2026: "Go with recommended rota"), choice A in example 12: someone on salary given one shift on a place's rota has
   every other day counted as a day off (₦200,000 becomes ₦400,000). The run warns and someone confirms, or HR puts it right with "Use usual
   days" (₦210,000). Stopping the run, or never paying extra for a day with no shift, were not chosen.
2. Joiners and leavers whose rota changes from week to week: every weekday they were ever on counts for the days outside their employment
   (the client-site rule), so their share comes out a little lower.
3. A line manager's rota for their own team now changes joiners', leavers' and unpaid-leave pay there, as at client sites.
4. Someone who changed shifts there may still approve the run (default 9): they and the others are told, nobody is stopped.
5. A company whose only owner is based at such a place, with no HR, can neither set the rule there nor change that owner's own shifts.
6. The adviser questions in `docs/RULES_NIGERIA.md` "Rotas at your own premises".

### 12.8 Starter guides and a real trial

**Customer sees:** one-page example setups for a charity, a shop and a factory, with invented names. Guidance only, nothing is created
for them. Charity, retail and factory certificate lists as editable starting points, saying nothing about what law requires.

**What changes:** `src/lib/setup/starter-kits.ts`, 3 pages in `content/help/`, `src/lib/certificates/presets.ts`. No migration.

**Done when:** one real charity, one shop and one factory (or the owner playing each with fake data) get from sign-up to a clock-in and
a draft pay run without help, and their sticking points are written down. Use those notes to re-order waves 2 to 6.

**Reviews:** phase-wide money and security check of wave 1. **Size:** small. **Needs:** 12.0 to 12.7, and 12.9.

#### What 12.8 built

**In plain words.** A charity, a shop and a factory each get a one-page example to copy, linked from Home's checklist and Help. The
company's certificate page shows a starting list for its own kind first. Then all three were played from sign-up to a clock-in and a
draft pay run, on the screens alone. What stopped or confused us is below: the small things are fixed here, the rest is listed.

| Part | What changed |
| --- | --- |
| Example guides | `set-up-a-charity`, `set-up-a-shop`, `set-up-a-factory` in Help, with invented names, posts and hours. No client, rate, pay figure or tax setting. Nothing is created for anyone |
| Home's card | "An example setup for your company" now shows for charity, shop and factory |
| Office, and Other | No example. The start-here page says so, and that the first three steps of the shop's are the same for a firm with its own office |
| Certificates | Starting lists for a charity, a shop and a factory, to edit. They say they are the company's own choice, never what the law asks for. Their types are kept under the sector "Other" |
| Browser test | `tests/e2e/own-premises-walks.spec.ts` plays the three walks at 390 and 1440, about 30 seconds each |

**No migration.** The certificate table only knows its first six sectors, so the new lists use "Other" instead of adding three.

**How to check:** sign up as a new company, choose Factory and "No", and follow the guide from Home.

**Claude defaults, for the owner to confirm**
1. A guide for an office comes later, if at all. The shop's steps read right for it.
2. The word "overhead" is gone from a company with Clients and billing off, and from everyone's own phone page.
3. Pay staff opens on the pay cycle whose pay day is next, not the one that has just started. Home already counted down to that one.

##### Trial notes (23 Dec 2026)

Played with fake data on a local copy: a charity (12 staff, one volunteer), a shop on a phone (staff list from a file, own word), a
factory with the full menu (departments, three shifts, an accounts team that doesn't clock in). All three reached a clock-in and a draft
pay run.

**Fixed here**

| Where | What went wrong | Now |
| --- | --- | --- |
| People, putting someone at a branch | After saving, the boxes went back to "Not set" though it was saved. **Saving again then took the person off their branch** | The boxes keep what was chosen |
| Adding a post, on own premises and on contracts | After a refusal, a Saturday that was ticked was gone on screen, and saving again left it out | The days stay ticked |
| People on a phone | The bar for ticked people hid the last rows, so a second person couldn't be ticked | The page scrolls clear of it, and the bar is shorter |
| Person's page | It says "Not mapped yet" with no way to do it from there | A link opens the right place |
| Pay staff | It opened on the cycle paid in January while Home said pay day was in 2 days | It opens on that cycle |
| A volunteer with no pay | The pay run said only "add a pay rate" | It also says how to stop paying someone here |
| First-day question about other organisations | A charity with donors had to guess | It says such a charity, shop or factory answers no |
| Words | The link asked "Shop, plant or branch?" but Shop isn't a choice | It asks "Branch, outlet or plant?" |
| "Overhead" and "Relief pool" | Shown to a shop, and "overhead" on a worker's own page | Gone there |
| Departments | Every person needs one, but the way to add the first was hidden | A link on People, and on Who clocks in |
| Rotations | It asked for a pattern first, then said rotations don't run at own premises | It says so at once |
| A branch's page | No next step after the posts | "Next: put people on the rota" |
| Small words | "1 workers", "These 1 workers", "New names become new clients: 1 department", a muddled line about RSA PINs | Put right |

**For later, in the order suggested**

| # | What we met | Suggested | Size |
| --- | --- | --- | --- |
| 1 | The same reset after a refusal on other forms | **Done in this slice** (owner's coordinator, 23 Dec 2026): "What a refused form keeps" below | |
| 2 | A new person's first branch starts tomorrow. Today they show as "Not mapped" on the rota and "No site" on the invite list, on the day an owner tries the app | Let the first one start today, when they have no earlier place, shift or pay to change | Small, touches pay |
| 3 | The Add form doesn't ask for the branch, so everyone is saved twice | Ask for it on the form, and as a column in the file for a company with no clients | Small |
| 4 | Filling a week takes one press per shift: 12 for a small shop, 97 for the factory in the guide | "Same person every day this week" | Medium |
| 5 | Rotations don't run at own premises, so a factory swaps its teams by hand | Rotations at own premises, with the rota deciding pay | Medium, touches pay |
| 6 | Employment type offers permanent, contract, casual and daily, and nothing for a volunteer, corps member or intern | Wave 2's staff file, after the adviser's answers on staff categories | Medium |
| 7 | "Post", "map" and "geofence" had to be explained | Plainer words, for example "job", "put at" and "clock-in area" | Small |
| 8 | "Shop" and "centre" aren't in the list of words | Add them | Small, needs a migration |
| 9 | The clock-in notice says "your supervisor clocks you in", which a shop may not have | Give the lawyer the wider wording with the next revision | Small |
| 10 | Help still lists client, contract and invoice pages to a company with no clients, and the certificate lists still offer Healthcare | Hide what is switched off; the owner decides on Healthcare | Small |
| 11 | Home's checklist, and the example with it, goes at the first clock-in, before the first pay run | Keep the link to the example beside "Get ready for payroll" | Small |

**What it says about waves 2 to 6:** items 2 to 5 stop a shop or factory in its first week, so they come before wave 2. Item 6 is a
reason to start wave 2 with the staff file, as planned. Nothing in the trial asked for waves 5 or 6.

##### What a refused form keeps

**In plain words.** After a refusal, a form showed your typed text but put ticks and choices back to how they first were. Fix the one thing
it asked for, save, and the old choices went in without a word. Now a refused form stays exactly as you left it. Only a password is cleared.

**The worst we found**

| Form | What the next save did |
| --- | --- |
| Add or edit a contract | Put every site of the client on it, whatever was unticked |
| Create a role | Ticked every part of the app again, so a role meant to hide Payroll showed it. What it can do was unticked |
| Change someone's role, or a company's plan in the admin portal | Sent the present role, or the first plan |
| Approve a new person's details | Made them permanent, with no category |
| A contract's VAT, and why it is off | Sent the old choice, with the new choice's reference |
| Stock movements | Took it from the first store in the list |
| Leave types, project budgets, tasks, risks, jobs, timesheet corrections | Sent the first or old choice, or asked for it again |
| Headcount, posts and patrol rounds | Sent the days as they first were |

Several lists also showed the old value after a good save, ready to be saved over the new one (a leave type, a task's status, reminders on or
off). They now show what was saved. The two-press forms of payroll, invoices and payments already brought single choices back; they now
keep everything.

**One fix, for every form.** `src/lib/keep-form.ts`: `keepForm` on the form, `useFormKey` where a form is drawn again from saved values,
and `data-kept` on a choice the screen holds itself. `Field` and `SelectField` do their part on their own.
`tests/unit/keep-form.test.ts` reads every screen and fails for a form without it, so a new one can't bring this back.

**Checked: all 340 forms in the app**

| Where | Forms fixed |
| --- | --- |
| Pay: payroll and payroll rules (several screens share one two-press form) | 9 |
| Clients, contracts, invoices, money in, ready to bill, billing settings, subscription | 52 |
| Access: team and roles, signing in and up, joining, your account, the admin portal | 38 |
| Bank account, its check, and bank change links | 9 |
| People and onboarding, leave, own time, departments, certificates, probation, leavers, ID cards, data | 70 |
| Rota, timesheets, offices and their posts, holidays, rotations, incidents | 25 |
| Projects, costs, stores | 51 |
| Company settings, the first day and the rest | 13 |
| The worker app | 16 |

That is 283 forms. The other 57 don't have the problem: 34 send without React's reset (uploads, searches), and 23 are a single button, a
sign-out or a filter in the address. Some of the 283 had nothing to lose, and have the same line so that the rule has no exceptions.

**How to check:** add a contract, untick a site, leave the name empty and save. The site stays unticked. `tests/e2e/kept-forms.spec.ts` does
this for a contract and a role.

**Pay cycle, from the review:** Pay staff says "Already paid this cycle outside Metalira? Choose the next one." Once a company has released a
run, it also names a later cycle whose pay day passed with no run.

##### What 12.8b built

Branch `slice/12-8b-wave-1-fixes`, migration `20270110140000_wave_one_signoff.sql`: the fixes from the money and security check of the
whole wave. A company that uses none of this gets the same payslips to the kobo.

**A worked example.** Musa earns ₦200,000 a month. He wasn't paid here from 20 September to 19 October, then was brought back, and a
missed-worker run paid that cycle: ₦200,000 on 20 working days. On 2 November his unpaid leave from 5 to 9 October is approved.

- Before: nothing came off, and nothing said so. Had the regular run paid him, ₦50,000 (5 of 20 days) would have come off the next run.
- Now: the next run takes ₦50,000 back, the same payslip to the kobo as for someone the regular run paid.

**What changed**
- **Late unpaid or part-paid leave** is taken back from the run that paid the person the cycle, whichever kind: regular, missed-worker or
  final pay (`private.pay_run_paid_cycle`, the same runs as `private.cycle_approved_at`). Once only: not on a later run, and not when either
  run is reversed and made again. Its days with no shift can be answered on the run, as for a regular run. The tax year is that run's own
  pay date.
- **Someone who has left** after a final-pay run is named on the next run ("leave correction waiting"), as after a regular run.
- **Refunds stay as they were.** Leave a missed-worker or final-pay payslip itself took stays frozen (MLTA5): correct it with a correction
  run. Leave a regular run took back is refunded when cancelled, wherever the cycle was paid.
- **One's own rotation:** nobody sets, stops or removes their own (MLPOW). Since 12.10 it can decide which unpaid leave days come off. Their
  own page says someone else must. Rota > Rotations only books shifts, so it is unchanged.
- **The warning before an undo** that nobody could approve looks at each pay cycle on its own, so one that is blocked already no longer hides
  another.
- **The activity log:** admins no longer read who is on their usual days instead of the rota. Two more events (`company.sections_changed`,
  `company.words_changed`) are written only by their own change.
- **The worker's pay estimate** says a cycle that is, or has a day, marked settled outside isn't paid here.
- **Lira's comparison of two runs** lists people now paid outside apart (`paidOutside`), never as having left.

- **From the bulk timesheet review:** a note on `private.timesheet_asker_mark`, and a test that holds the text of the helpers it must follow.

**How it was checked:** `tests/rls/late-leave-off-cycle.test.ts` compares two people through the real engine, one paid by the regular run and
one by a missed-worker run. What the next run reads about late leave was compared before and after for every company in the test database:
only companies with a missed-worker or final-pay run and late leave differ.

**Good to know**
- A company whose only owner is linked to an employee record, with no admin or operations manager, can't put that owner on a rotation.
- A missed-worker or final-pay run already approved is looked at too, up to 400 days back, but only for late unpaid leave decided since 12.8c
  went live; older leave is named to HR instead (below). If the leave has no working days in it, the next run records it at ₦0, as after a regular run.

##### Late leave, made safe (12.8c)

Branch `slice/12-8c-late-leave-safe`, migration `20270110145000_late_leave_safe.sql`, from the money review of 12.8b. Production had no
missed-worker or final-pay runs and no approved leave when it was written, so nobody's pay changed.

- **From a date.** After a missed-worker or final-pay run, only leave decided after this went live (`private.late_leave_from`, written once by
  the migration) is taken back by itself. After a regular run nothing changes.
- **Older leave** is never taken back. The next run names it to HR ("Late leave to check", to acknowledge, never blocking). It is asked once:
  not again after a run with that warning is approved, unless that run is reversed.
- **A deduction added by hand** that corrects that very payslip: the run says so, with its amount and which run it is on, beside the leave it takes back, so it isn't
  taken twice.
- **Someone who has had their final pay:** the warning says to agree it with them and settle it outside payroll, and is asked once too. A run that
  only takes money off can't be approved.
- **The worker's pay estimate:** late days settled outside never hide a cycle that a payslip here already pays.
- **Lira's comparison of two runs** lists people paid here again apart (`paidHereAgain`), never as having joined.

**Good to know:** payroll can't tell that a hand correction was for a leave. A deduction that doesn't name the payslip it corrects, or cash,
isn't noticed at all. So after a late unpaid leave, don't take it off by hand as well: the next run does it.

##### Two rules (12.8d)

**Owner (23 Dec 2026): "Yes to both"**, to exactly this:
1. Whoever changes a worker's rotation, or switches their clocking in on or off, can't approve the pay runs it affects; a rotation change
   counts only when it actually affected someone's pay in that run; the app warns before saving when nobody could approve.
2. Managers can't change their own shifts at client sites: add, move or remove, also when sick; an admin, another ops manager or their own
   line manager does it.

Branch `slice/12-8d-two-rules` (from 12.8c), migration `20270110150000_two_rules.sql`.

**Rule 1.** Two more answers in `private.pay_change_authors`, so approving, releasing, "who can approve" and "whose turn" all follow.
A reversal doesn't: it takes back what a run paid, and who may approve one is as before.
- **Compared with** the last approved run that paid that person. Set back to what it was, by anyone, nobody counts. Once a run has been
  approved with it, it is how things are.
- **Clocking in** (`attendance_change_authors`): whoever wrote the setting that switched someone the run pays, on any day of its cycle: their
  own, or their staff category's, department's (or one above it) or office's. For someone no run has paid yet, only settings written since
  they were added: joining a team that is already off was nobody's switch.
  Every level that says the answer they have now counts: switched off by department and then by name, both people do. Said again by
  someone else, the first one still counts.
- **A rotation** (`rotation_change_authors`) decides two things in pay: which days of leave with no shift are working days (12.10), and which
  rostered days not worked come off under the rotation clause. On each such day of the run, and of late leave it takes back from an earlier
  cycle, the rotation now is compared with the one that last run went by. Where it says something else, whoever set the one in force
  counts, or, with none in force, whoever took it off that day. A rotation changed for someone with no such day counts for nobody.
- **Days, not naira:** somebody can count although the sum comes out the same, for instance on fully paid leave. Never the other way round.
- `private.worker_rotation_changes` keeps every end set or brought earlier and every planned rotation taken off, with who did it. Two people
  each bringing an end earlier each count for their own days. One taken off after a run's approval still counts for that run.
- **The warning:** when nobody could approve the first run the change can affect, setting or stopping a rotation is refused once (MLRTA) and
  the form asks for a tick; "Who clocks in" says so at the check, with a tick to save (MLTGB). Someone who doesn't approve payroll isn't asked.
  Going ahead is on the activity log: `no_approver` on `attendance.set`, and `worker_rotation.no_approver_known`.
- **Speed:** with 1,500 people, 300 on leave, who can approve takes 0.3 s. The list is worked out once a question, not once for each person
  who might approve; a test counts it.
- **Speed without statistics** (`slice/rotation-check-plan`, migration `20270111120000_rotation_check_plan.sql`): for a company the database
  has no statistics for, the checks could read every shift the company has for each person, or pair everyone with everyone. The two
  functions now find rows by the person's own index and join by hash, so the time no longer depends on statistics. Answers are the same.
  **A later migration looking up one person's rows in `rotation_change_authors` or `rotations_known` keeps `is not distinct from` on the
  company; `=` brings the slow plan back.** A test counts the shift rows read.

**Rule 2.** 12.7's guard on shifts now covers every client site, whatever the role, for a record linked to the login now or in the past.
- Refused with one sentence: "You can't change your own shifts at a client's site. An admin, another operations manager or your line manager
  does it."
- Copying a week, applying rotations and filling gaps (Lira's cards too) leave one's own shift out, say why, and do the rest. The picker
  doesn't offer one's own name. One's own shift on the rota has no Remove.
- Approved leave still takes one's shifts off. Publishing a week one is on stays allowed. Moving oneself to an office while booked at a
  client's site is refused the same way.
- One's own office shifts are as before: refused only where the rota decides pay (12.7), and for HR and line managers.

**Claude defaults** (under the owner's delegation, 23 Dec 2026)
1. A move to another department, category or office is not a switch: 12.9 keeps no record of who made it.
2. An approver isn't told which change bars them, only that they changed the run, as before.
3. A stop or change made before this went live names nobody as having stopped it.
4. A rotation is judged by days, not by the final sum, which errs towards counting somebody (money review, 23 Dec 2026).

**Good to know**
- The warning looks at what is known when saving. Leave approved later can still make a rotation count, so in a small company it is better
  that someone who doesn't approve payroll sets rotations.
- One owner and nobody else: they can't change their own client shifts at all, and nobody can approve a run they switched someone on, unless
  it is set back. Adding an admin, an operations manager or a Finance person solves both.
- Changing someone's shifts (not their rotation) still doesn't bar anyone from approving.

**How to check** (Vercel preview, fake data)
1. As the only owner, open Settings > Who clocks in and switch someone off: the check asks for a tick. As HR, it doesn't.
2. As an operations manager linked to an employee record, open the rota at a client's site: your own name isn't offered, and your shift can't
   be removed. Another operations manager can do both.

### 12.9 Time and attendance by group (added by the owner, 21 Dec 2026)

**Customer sees:** time and attendance switched on or off for a department, a staff category (12.3), an office or one person, from a
chosen date. Example: a factory's floor staff clock in; its accounts team is on salary and never sees a clock-in screen.

| | Attendance on | Attendance off |
|---|---|---|
| Worker app | Clock-in, shifts and hours, as today | None of these. Leave, payslips and the rest stay |
| Managers | Rotas, late and no-show flags, timesheets, as today | No flags and no timesheets for these people; not offered for a rota |
| Pay | As today | Monthly salary in full, with leave, joiners and leavers as today |

**Today:** Shifts is one switch for the whole company. Monthly pay already doesn't depend on clocking in; daily pay needs approved days
and hourly pay needs approved hours. So this slice adds the switch and shouldn't change how pay is worked out.

**What changes**
- Migration `..._attendance_groups.sql`: dated versions (group or person, on or off, from and to, who), insert-only history, RLS, audit.
  One database function answers "does this person clock in on this date?" and everything reads it.
- A person's own setting beats their groups'. Where groups disagree: category, then department, then office (Claude default).
- Set by owner, super admin and HR, never on one's own record (Claude default). Never through Lira (Claude default).
- **Before a category can switch attendance, setting one's own category must be refused** (review of 12.3). Today HR, an admin or an owner
  may set the category on their own record, because it decides nothing. Once a category switches attendance, that would let someone switch
  their own clock-in off. Refuse it in the database for every route (person form, import, a linked manager login), as with one's own pay.
- Off is refused while anyone in the group is paid by the day or hour, naming them, because they would be paid ₦0. The same check runs when a pay rate
  changes to daily or hourly, or a person moves into a group that is off.
- Starts from today or later (Claude default). Shifts already on the rota after the start date are listed and must be removed first
  (Claude default). Days already worked stay and are paid.
- The company's Shifts switch still wins: off there means off for everyone. Crew clock-in, office clock-in, a linked manager's My time,
  patrol scans, reminders, the morning email, Home counts and Lira all follow the same answer.
- Existing companies: everyone stays on.

**Missed shifts (owner, 21 Dec 2026): flag only.** A monthly-paid person with attendance on who misses a shift is flagged for HR; no pay
is taken off automatically. The rotation deduction clause (L2.19) is unchanged. Automatic deductions would need the employment lawyer first.

**Risks:** someone switched off by mistake stops being flagged; a daily-paid person reaches a group that is off and is paid nothing.

**Tests and done when:** golden pay fixtures unchanged to the kobo; a switched-off monthly person is paid in full with no timesheet
warnings; every route to "daily or hourly and off" is refused in the database; a start date mid-cycle; another company unaffected.

**Reviews:** money and security. **Size:** medium to large. **Needs:** 12.3 and 12.4. Build before 12.7, which touches the same payroll read
and whose merge is held.

##### What 12.9 built

**Migration** `20270101100000_attendance_groups.sql`.
- `attendance_settings`: insert-only dated versions, "clocks in", "doesn't clock in" or "no setting of its own", for one person, a staff
  category, a department or an office. The newest version from a day or before holds that day. RLS (owner, super admin, admin, HR and ops
  manager read), CR.4 area People, truncate guard, 9.2's deletion bypass, one `attendance.set` audit row each. Nobody writes it except
  `set_attendance`. No row until someone sets one, so existing companies change nothing.
- `private.attendance_moves`: the department and category a person had, and where a department sat, before each change made while the
  company has settings. So a past day is answered as it stood that day.
- **The one answer:** `private.attendance_answers(company, people, days)` for any list; `private.attendance_off`, `private.clocks_in` (the
  company's Shifts switch wins) and `private.attendance_off_ranges` (as dates) are the same answer. Order: the person's own setting, their
  staff category, their department (its own, else the nearest one above it that says something, 12.6), then the office they are mapped to.
- `set_attendance` (owner, super admin, HR; never through Lira) with a dry run: who changes, who is paid by the day or hour, whose shifts
  come off first, what planned change it replaces.
- Readers: `my_attendance` (worker app, My time), `attendance_off_people` (rotas and checks; a line manager's own team), `person_attendance`
  (the person page).

**Never off and paid by the day or hour (MLTG2), on every route and date ahead.** Checked in the database on: the setting itself; a new
person (Add employee, import, invite approval); a change of department, category, status or dates (one or many people, the import); a mapping
to or from an office, now or later; a new, scheduled, backdated or reopened daily or hourly rate (cancelling a planned move to monthly pay
included); and a department moved under another. The refusal names up to five people to the owner, HR and Finance (who see pay on screen, with People or Payroll shown);
anyone else, and every Lira card, reads "Someone here has to clock in, so this can't be saved. Ask the owner or HR." Two changes at the same moment take turns, so two that
are each fine alone can't meet.

**Never off and on a shift.** A setting or move is refused while shifts are booked after it starts (MLTG3); nobody who is off is put on one
(MLTG9).

**One's own.** MLTG5 one's own setting; MLTG6 one's own category, always, in any company; MLTG7 a move of one's own department or office, or of
a department above oneself, that would change one's own answer. A group one belongs to can be set: the person who sets it stays as they were
(their own answer is written on their record beside it), so a sole owner or sole HR person is never stuck and never switches themselves.

**Screens.** Settings > Who clocks in (`/app/settings/attendance`, under More settings) and "Clocks in" on the person page: check first, then
confirm. Registry `attendance.set`, `agent: false`.

**What each part does for someone who is off**

| Part | Before the start date | From the start date |
|---|---|---|
| Worker app menu, Home and Clock | As today | No Clock, shift card, Clock in button or My shifts. A saved link says they don't need to clock in. A shift they still hold today, or an open clock-in, keeps the clock until it is done |
| Worker app My hours | As today | Shown while they have days in the last 62 days, to check or dispute; then gone |
| Worker app leave, payslips, incidents, Me | As today | The same |
| Clock-in on the phone (online or saved offline) | Accepted, also when sent later | Refused with no shift (MLTGA); a clock-out still closes an open clock-in |
| Linked manager's My time and My hours | As today | Leave the menu the same way; My leave and My pay stay |
| Crew clock-in | As today | Not on the crew list; a crew punch needs a shift, which they can't have |
| Office clock-in | As today | The same refusal as the phone |
| Patrol scans | As today | Need a shift, so none |
| Rota, picker, fill gaps, copy last week, rotations | As today | Not offered when off all week; refused on an off day; a copy or rotation skips them and says so |
| Late, no-show and missing-punch flags, no-show nudge, Live attendance | As today | None: each needs a shift |
| Timesheets, their reminders, the morning email, Home counts | As today | No days are made, so nothing to approve or count. Days already worked stay, can be approved and are paid |
| Payroll run | As today | Working days are the usual days, as for office staff: full monthly salary, joiners, leavers and unpaid leave as today. No rotation deduction and no "working week guessed" warning for those days. A day they still hold a shift (the day they were moved) stays a rostered day, so it is paid once |
| Payroll approval | As today | Refused ("Something changed while you were approving") when a setting or a move for that cycle or earlier was made after the approver's check began |
| Labour cost, overhead and margins | As today, to the kobo | Pay follows their working days: a standard shift each, next to any approved hours. At an office, or with no client site, it is overhead, as while they clocked in. Mapped to a client's site, it stays on that site with no contract. A switch in the middle of a cycle leaves the client only the days before it. Holidays and approved leave weigh nothing |
| "Paid with no approved day" check (run page, Lira) | Counts them | Leaves out someone off for every day of the cycle they are employed |
| Pay estimate, final-pay estimate | As today | The same reads as the run |
| Readiness checks (13.1) | No attendance check there | The same |
| Leave days, balances | As today | Usual working days, even when a shift is booked after they are back on |
| Lira | As today | The same reads and refusals as the screens. No tool changes who clocks in; the database refuses any request carrying a Lira card (MLTG0), and a card is never told who is paid by the day or hour |
| Company export | Settings and history included | The same |

**New functions:** `private.attendance_at` (people and days in pairs), `attendance_answers`, `attendance_off`, `clocks_in`, `attendance_off_ranges`,
`attendance_pay_off_ranges` (without the days they hold a shift), `attendance_person_breaks`, `attendance_breaks`, `labour_off_days`,
`from_lira_card` (any Lira card header, fail closed; other functions can move to it), `may_name_pay_type`,
`attendance_in_use`, `attendance_pay_conflicts`, `attendance_shift_conflicts`, `attendance_names`, `assert_attendance_pay`,
`assert_attendance_shifts`, `attendance_lock_person`, `attendance_own_ids`, `attendance_keep_own`, `attendance_assert_own`,
`my_attendance_state`, `payroll_attendance_extras`, the trigger functions, and `set_attendance`, `my_attendance`, `attendance_off_people`,
`person_attendance` with their public wrappers.

**Restated,** each by replacing named lines of the live function (marked "12.9"; the migration stops if a line isn't there exactly once):
`payroll_run_inputs`, `record_punch`, `my_clock_context`, `shift_assignments_guard`, `copy_last_week`, `crew_today`, `rotation_plan_context`,
`bulk_map_workers`, `leave_count_days`, `my_leave_calendar`, `approve_payroll_run` and `pay_change_start` (both 12.4's), and `labour_cost_lines` (one more column,
`off_minutes`, so it is made again) with 7.5's copy `labour_cost_rows_all`. `labour_cost_split` is written out whole.
The payroll read adds a key only to someone who is off on some day it reads, so every other run keeps the same inputs and fingerprint.

**Claude defaults** (under the owner's delegation, 22 Dec 2026)
1. Order when groups disagree: category, department, office. An office "off" gives way to any department above that says "on".
2. A setting starts today or up to a year ahead. A newer change replaces planned ones after its start, and the check says which.
3. Setting a group one is in keeps oneself as one was; someone else changes that person.
4. One's own category is refused even in a company with no settings.
5. Someone moved into a group that is off keeps today's shift; later ones come off first. A setting looks from its start date.
6. My hours stays for 62 days after the last day worked.
7. Only the owner, a super admin, HR and Finance are told who is paid by the day or hour, and never through Lira. What is left: a refused
   move still hints at how someone is paid (not how much), and "doesn't clock in" always means monthly pay.
8. A category, department or office with no setting shows "No setting of its own". A deleted department's history keeps its name.
9. With the company's Shifts off, settings can still be made and apply once it is on.
10. A failed read of one's own answer shows the app as before; the database still decides each clock-in.
11. Before a manager's login is linked to their record it isn't "their own", as with pay (MC.1).
12. Someone off who is mapped to a client's site keeps their cost on that site; with no Work Unit there is no contract, so it shows under
    the site, not a contract.
13. One standard shift of weight a working day, so a long shift worked before a mid-cycle switch weighs more than a day off.
    A person's usual days and the company's standard shift are read as they are today, so changing either can move past labour splits
    between places a little. The total never changes, nor does anyone's pay.
14. Someone mapped to two client sites on one day while off: that day's cost goes to the site mapped latest.
15. Approval looks 10 seconds further back than its own check for attendance changes, since a change is stamped just before it is saved.
    An approval within 10 seconds of one is refused; trying again works.

**Review fixes** (22 Dec 2026, same migration; security and money reviews of PR #273, no High)
- Security: M1 the neutral sentence above; M2 MLTG0 now reads the card header a real Lira card sends; L1 `attendance_off_people` needs
  People, Roster or Payroll shown; L2 the bulk mapping preview shows who can't move (with a general reason to
  anyone who doesn't see pay); L3 bulk changes lock people in one order; L4 someone
  off isn't asked for location consent before MLTGA.
- Money: M1 a held shift is never an off day for pay (a Saturday worked on the day of the move paid ₦210,000, now ₦200,000); M2 labour
  cost and overhead; M3 leave days; L1 approval; L2 the "no approved day" check for joiners and leavers; L3 the review's worked pay as
  tests; L4 the payroll read asks about each person's own dates only (2,000 people, each with their own start: 3.8 s before, 0.07 s now); L6 the labour row above.
- Found while fixing: a setting was refused while anyone in the company, not only the people it changes, kept a shift on the day they
  were moved. It now looks only at the people it changes.

**After 12.4 and 12.5** (22 Dec 2026)
- 12.4's `set_worker_pay_exclusion` and `settle_worker_pay` now refuse the header a Lira card really sends (MLNP0), in the one function both
  start with.
- 12.5's words: Settings > Who clocks in, its card and the person page say the company's own word for office and staff.
- From 12.4's last review: undoing a settled record when nobody could approve afterwards says who should undo it instead, since an undo
  can't be undone.

**Open**
- Functions older than 12.4 still look for Lira in a setting nothing writes. Move them to `private.from_lira_card`.
- A project's labour (8.8) is still shared over approved days only, so a mid-cycle switch leaves the whole cycle's pay on the projects
  worked before it. Owner to decide whether days off should weigh there too.

**How to check** (Vercel preview, fake data)
1. Settings > Who clocks in: change a department to "Doesn't clock in". Someone paid by the day in it is named and it can't be saved.
2. Set that person to "Clocks in" on their page, then save the department.
3. Sign in as a monthly person in it: no Clock or My shifts; Leave and Payslips are there.
4. Roster: that person isn't offered. Prepare a run: full salary, no warning about their days.
5. As HR, open your own record: you can't change whether you clock in, or your staff category.

### 12.10 Leave on days with no shift planned

**Owner (22 Dec 2026): "Yes, build both steps and put them live".** Client sites and any staff on a rota, monthly pay.

**The fault.** The rota refuses a shift on a day of approved leave. So when leave is approved before the rota is planned, those days show
nothing, and once a later shift is planned payroll read them as days off. Unpaid leave took nothing off; a joiner or a leaver was paid
too little; someone on leave the whole cycle was paid ₦0 and blocked the company's run.

##### What 12.10 built

**A worked example.** Musa earns ₦200,000 a month and works Tuesday to Saturday. The cycle 20 September to 19 October has 20 working days.
He takes unpaid leave from 6 to 10 October, approved before the rota was planned. The rota shows 15 shifts and nothing on those 5 days.

- Before: 15 working days, all worked, so ₦200,000 and nothing said.
- Now: his other weeks are all Tuesday to Saturday, so 6 to 10 October are 5 working days of leave. 5 of 20 days come off: ₦150,000. That is
  exactly what he gets when the rota is planned first.

**Before and after,** ₦200,000 a month, Tuesday to Saturday, next cycle planned. Both orders of planning and approving now give the last
three columns.

| Case | Before: paid | Half | Unpaid | Now: paid | Half | Unpaid |
|---|---|---|---|---|---|---|
| 6 to 10 October | 200,000 | 200,000 | 200,000 | 200,000 | 175,000 | 150,000 |
| The whole cycle | 0, blocks | 0, blocks | 0, blocks | 200,000 | 100,000 | 0, no block |
| Joined 5 October, leave 13 to 17 | 66,666.67 | 66,666.67 | 66,666.67 | 100,000 | 75,000 | 50,000 |
| Joined 12 October, leave 13 to 17 | 0 | 0 | 0 | 50,000 | 25,000 | 0 |
| Left 10 October, leave 29 September to 3 October | 133,333.33 | 133,333.33 | 133,333.33 | 150,000 | 125,000 | 100,000 |
| Left 10 October, leave 6 to 10 October | 150,000 | 130,000 | 110,000 | 150,000 | 125,000 | 100,000 |
| 4 on, 4 off, leave 6 to 13 October, rotation recorded or answered | 200,000 | 200,000 | 200,000 | 200,000 | 175,000 | 150,000 |

**More cases,** unpaid leave, the same pay whichever was done first:

| Case | Before the review | Now |
|---|---|---|
| 4 on, 4 off, leave 6 to 13 October, leaves 13 October | 111,111.11 or 94,117.64, nothing asked | asks; answered, 100,000 (8 of 16) |
| The same, still employed, rota planned only to 13 October | 140,000 or 133,333.33, nothing asked | asks; answered, 150,000 (12 of 16) |
| 4 on, 4 off, leave 6 to 13 October, 8 October a public holiday they were due to work | answered 160,000, by rotation 162,500 | 162,500 both (3 of 16) |
| Tuesday to Saturday, 13 to 17 October answered, then the shifts after 3 October taken off | 137,500 | 154,545.45 (5 of 22: the days from 4 to 12 October are usual working days again) |

**Late leave, taken back in a later run** (₦200,000 a month, the paid cycle had 10 shifts, leave 29 September to 3 October and 6 to 10
October, both approved after it was paid):

| Case | Later pay before the review | Now |
|---|---|---|
| Both unpaid, taken in November | 66,666.66 | 100,000 (5 of 20, twice) |
| One paid, one unpaid | 133,333.33 | 150,000 |
| One half pay, one unpaid | 100,000 | 125,000 |
| The second approved a month later | November 133,333.33, December 133,333.33 | November 133,333.33, December 166,666.67: together the same 100,000 off |

**The rule** (`src/lib/leave/no-shift.ts`; the same in the database, `private.leave_no_shift_days`; 1,500 made-up cases compare the two). A
leave day with no shift is a working day when, in this order:
1. whoever prepares payroll said so (below);
2. the person's recorded rotation has them on;
3. their own week is steady and has that weekday;
4. the rota around the leave shows no week of its own, and it is one of their usual working days;
5. otherwise their week changes: nobody guesses. The day stays as it was and the run asks.

**After the last shift** the usual working days count, unless the leave starts on or before that shift or follows straight on from it. Then
the rotation or the steady week decides, and a week that changes is asked about. For a week that changes, "straight on" means no more days
between than the longest run of days off they had in the 12 weeks before the leave. Once answered, the days between are days off, as when
the rota is planned first. An answer left behind after the rota is cut back decides its own day only.

**Steady** means: take the whole weeks nearest the leave, up to 4 before and 4 after, within 12 weeks, that no leave, office day or day
without clocking in touches, between their first and last shift. Public holidays aside, every weekday is either always worked or never.
There must be at least 2 such weeks and 10 days. One day that differs makes it "changes". Too little to tell counts as usual days only when
what there is agrees with them. Rules 3 and 4 never count more days in a week than the company works, shifts already planned that week
included.

**Not changed:** a day with a shift; a gap before a shift inside the same leave (the rota was planned first, so it was a day off); a public
holiday is never a day of the leave (it counts among the cycle's working days when they were due to work it); office days on usual-days pay; days someone doesn't clock in (12.9); anyone with no such leave. The run's inputs gain a key only for
people with such days, so every other run keeps its inputs and fingerprint.

**When it starts.** From each company's first pay cycle that begins after the deploy (`private.leave_no_shift_starts`, written once by the
migration). A company made later starts at once. A posted run is never worked out again. Leave approved late, for a cycle already paid, follows
the cycle its days are in, as that run's rota stood when it was approved. A balance already charged isn't counted again.

**Several late leaves of one paid cycle** share one base: that run's working days plus the days with no shift of every leave approved after it,
paid ones and those already taken back included. Together they never take more than the pay for their days on that base. One taken back
before the next was known took its days on a smaller base, so the next takes that much less, down to ₦0.
Weeks any approved leave left empty, whenever it was approved, are left out when their own week is judged; a week left empty with no leave
to explain it makes it "changes", so the run asks. Leave the paid run already knew isn't asked about again.

**When the first took too much:** later leave with full or part pay makes the base bigger, so the first should have taken less. Example:
₦66,666.67 taken on 15 days; 5 more days of late leave make it 20, so with full pay ₦50,000 was right (₦16,666.67 too much), and at 75%
₦62,500 for both (₦4,166.67 too much). Nothing is given back by itself. The run warns "₦16,666.67 too much taken back for leave" with the
person and the cycle (`leave_over_taken`, to acknowledge, never blocking) and says to add that much as an earning adjustment. It is asked
once: what an approved run already warned of is left out from then on (`told_kobo`), whether it was added or only acknowledged. If more
becomes due, only the difference is asked. If that run is reversed, it is asked again: a reversed run's
adjustments are copied onto the new one, so the warning says to check there first. It also says to tick "Counts toward pension" when it
came off basic, housing or transport, but not when all of it was taken after tax (that never lowered the pension base). A difference under ₦1 is rounding.

**Someone who joined or left inside the paid cycle:** payroll can't put that cycle right by itself, so nothing is asked and an answer is
refused (MLLN2). The run names the days. Paid too little: an earning adjustment. Paid too much: a deduction by hand is allowed only for a loan,
an advance or something the worker asked for in writing (MLSX9), so otherwise it is settled outside payroll.

**The warning** `leave_no_shift`, from the deploy for every cycle, to acknowledge, never blocking, with the person and dates.
- Before the rule starts: unpaid and part-paid leave always; paid leave only for someone who joins or leaves in the cycle, or has no working
  days in it.
- After: only days nobody can tell.
- Someone on leave the whole cycle no longer blocks the company's run. `no_rostered_days` still blocks when leave isn't the whole reason, and
  says so when they were on leave.

**The recorded answer,** on the run under "Leave days with no shift" (Anomalies and Submit steps). For one person and one leave, tick which of
the days were working days (All and None as shortcuts), with a reason. The first press shows pay before and after; the second saves and works
the run out again.
- Who: those who prepare payroll (owner, super admin, HR, with Payroll shown). Never one's own record (MLPOW), never through Lira (MLLN0).
- Which days: approved leave with no shift, a public holiday too (for the cycle's working days only), never an office day or a day they
  don't clock in (MLLN2). Not once a run that
  pays them is submitted, approved or released (MLLN3).
- Kept with the leave, not the run, so a discarded or remade run and a final-pay run have it. A cancelled leave has none.
- `leave_day_answers`: insert-only, the newest answer for a day counts, taken back by a new row, audited, in the run's inputs. RLS as payroll,
  CR.4 Payroll, truncate guard, 9.2's deletion bypass.
- Whoever answers can't approve or release a run it changes. When nobody else could, the form says so and needs a tick (MLLN4).
- The approver reads each answer: who, when, why and what it adds or takes off before tax.
- It works before the rule starts too. Unanswered days keep their result and the warning.
- It is unpaid or part-paid leave on confirmed days, never a new kind of deduction.

**Where it counts:** regular, final-pay and missed-worker runs, the leaver's estimate, the worker's pay estimate, labour cost (it splits each
payslip's cost), leave days when a request is sent, and the count on the leave form.

**Migration** `20270101120000_leave_no_shift.sql`. New: `private.leave_no_shift_starts`, `leave_day_answers`, `answer_leave_days`,
`payroll_leave_days` and private helpers. `private.leave_days_without_shift` is the one read of the rule and takes where it applies; 12.7 adds
offices there. Changed by replacing one named line each, marked "12.10": `payroll_run_inputs`, `payroll_leave_corrections`,
`leave_count_days`, `my_leave_calendar`, `payroll_anomaly_severity`, `pay_change_authors`, `log_audit`. **A later migration redefining any of
these must keep the "12.10" lines.**

**Claude defaults** (under the owner's approval, 22 Dec 2026)
1. The definition of "steady" above.
2. The recorded answer itself, for a rota that changes from week to week.
3. A leaver's last days on leave follow a steady week or a rotation too, instead of Monday to Friday.
4. If an answer changes how many days a leave takes from a balance, the form shows it and the balance stays: HR adjusts it under Leave.
5. An answer can be taken back by anyone who may answer. Undoing only one's own answer doesn't stop one approving.
6. "Straight on" for a week that changes: the longest run of days off before the leave, above.
7. A second late leave takes less when the first was taken on a smaller base, so the total is right (above).
8. Correction and one-off runs never ask: those days belong to the run that pays the salary.

**Gaps**
- A shift changed at a client's site between the approver opening the run and approving isn't caught, as before.
- A rotation can only be recorded from tomorrow, so for a past cycle the answer is the way.
- Two late leaves both taken back, then one cancelled: it is refunded exactly what it took, and the other isn't worked out again on the
  smaller base. Example: ₦50,000 each on 20 days; one cancelled gives ₦50,000 back, though the other alone would be ₦66,666.67. In the
  worker's favour. If the first was taken alone (₦66,666.67) and is cancelled after the second took ₦33,333.33, ₦66,666.67 comes back.
- Two take-backs done again that take too little, in the worker's favour, with no warning. Leave 1 took ₦66,666.67 and leave 2 ₦33,333.33;
  the run that took leave 1 is then reversed, so leave 1 is taken again on 20 days (₦50,000): ₦83,333.33 together instead of ₦100,000.
  Leave 1 taken, then leave 2, then leave 1 cancelled and refunded, then leave 3 approved: ₦100,000 together instead of ₦133,333.33.
- "Too much taken back for leave" isn't worked out for: a cycle they joined or left in (that leave is settled by hand, above); someone
  no longer on a run; late leave with full pay whose days nobody can tell (their week changes: such leave can't be answered). If the first
  was taken after tax (an earlier tax year), the adjustment is taxed all the same, so ask the accountant. One adjustment can't split pensionable pay from other pay, and doesn't
  put back NHF. If the amount was added and
  the later leave is then cancelled, it isn't asked back.
- Two late leaves in one week, counted by usual days, for a company whose usual days are more than its working days a week: the weekly limit
  is checked for each leave alone.

**How to check** (Vercel preview, fake data)
1. Approve 5 days of unpaid leave for someone next month, then plan the rest of their weeks. Prepare the run: 5 days come off.
2. For someone on 4 on, 4 off with no rotation recorded: the run warns. Open "Leave days with no shift", tick the days, check the pay, confirm.
3. As Finance, open the same run: the answer, its reason and the naira are there. As the person who answered, approving is refused.

## Waves 2 to 6

Each gets its own detailed plan and approval. Sizes are rough. Lira support is part of each slice.

### Wave 2: the staff file everyone needs

**Detailed plan: [docs/PHASE_12_WAVE_2.md](PHASE_12_WAVE_2.md) (22 Dec 2026), approved the same day ("Yes to all, build and merge wave 2"), 2.6a held until the owner has tried it.** The owner answered both gate
questions the same day; the detailed plan replaces the outline below where they differ.

- **2.1 Staff documents** (medium). A private file per person with expiry dates. Table `worker_documents`, private bucket, person page.
  Needs nothing. Gate: privacy assessment update; how long to keep them (adviser).
- **2.2 Offer letters, e-signature and policies** (large). Templates, staff sign or accept in the app. Tables for templates, sent documents,
  signatures. Needs 2.1. Gate: whether e-signatures are valid for employment contracts (lawyer).
- **2.3 Joiner and leaver checklists** (medium). Task lists created when someone joins or leaves. Needs 2.1.
- **2.4 Equipment register** (medium). Laptops, phones, radios, keys given and returned. Separate from the materials store. Needs 2.3
  for exit checks. Gate: nothing is deducted from pay without a signed agreement (already built).
- **2.5 Custom fields and org chart** (medium). Your own fields on a person; a chart from line managers. Needs 12.6.
- **2.6 Two-step sign-in and change history** (medium). Optional second step for managers; a screen over the existing audit log. Security review.

### Wave 3: pay and time for more kinds of work

One slice at a time, each with a money review.

- **3.1 Flexible allowances and pay grades** (large). Named pay items and grade and step tables instead of 4 fixed parts. Changes the pay
  engine. Gate: which items count for pension and tax (accountant).
- **3.2 Weekly pay** (large). A second pay cycle. Gate: PAYE and deductions for weekly pay (adviser).
- **3.3 Expense claims** (medium). Claim with receipt, approve, pay with salary or bank file. Gate: tax treatment (accountant).
- **3.4 Contractor payments and cost splitting** (large). Pay contractors by bank file; split a person's cost across grants or projects.
  Needs 3.1. Gate: withholding tax (accountant).
- **3.5 Breaks, leave and overtime settings** (large). Break records, half days, accrual, overtime rules. Gate: lawyer.
- **3.6 Shift swaps, open shifts and shared tablet** (medium). Workers offer and claim shifts; clock in on one device with a PIN.
  Needs 12.7 for own premises. Privacy assessment update.
- **3.7 HMO register and regulator-ready schedules** (medium). Who is on which plan; files in each pension manager's layout.
  Gate: health data rules and contribution rules (adviser); real sample files. Enrolment itself stays with the insurer (partner).

### Wave 4: customers set their own rules

- **4.1 Search and manager inbox** (medium). One search box and one list of things to act on. Extends "Needs you today".
- **4.2 Approval settings** (large). Add steps to leave, expenses and others. Can add a step, never remove the two-person rule. Security review.
- **4.3 Groups by rule and access by branch** (large). "Everyone at the Ikeja outlet"; a manager limited to one branch. Changes row-level
  security widely. Needs 12.6. Security review.
- **4.4 Report builder** (large). Pick columns and filters, save and download; personal numbers never available. Needs waves 2 and 3.
- **4.5 Ready-made automations** (medium). A few switches such as "remind before a document expires". Email and in-app only.

### Wave 5: talent

- **5.1 Performance and goals** (large). Review rounds and forms. Gate: privacy assessment update.
- **5.2 Training** (medium). Assign courses and record completion; extends certificates. No course library.
- **5.3 Pay reviews and headcount plan** (medium). Propose new dated pay rates; planned against actual posts. Needs 3.1. Money review.
- **5.4 Recruiting** (large). Openings, applicants, pipeline, then invite. Public form, so security review and applicant privacy notice.
- **5.5 Surveys** (small). Short staff surveys, anonymous above a minimum group size.

### Wave 6: connect and spend

Build when paying customers ask by name.

- **6.1 Accounting export, then connection** (medium, then large). Journal file first; a direct link needs the accounting firm's programme (partner).
- **6.2 Purchase requests** (medium). Request and approve; no payment.
- **6.3 Supplier bills** (large). Record, approve, bank file. Needs 6.2. Two-person approval of the file and of supplier bank changes. Money review.
- **6.4 Google and Microsoft staff accounts** (large). Create and remove accounts with the customer's own login. Gate: Google and
  Microsoft app approval (partner).
- **6.5 Connection for other software** (large). Read-only keys first. Security review.

Left out, as before: company cards, holding money, travel booking, employer of record (refer to a firm that does it), device
control, password manager, app builder, phone-store apps. Quotes for service businesses stay a separate planned item.

## Order

| Step | Slices | Run in parallel? |
|---|---|---|
| 1 | 12.0 | Alone. It changes the access rules others sit on |
| 2 | 12.1, 12.2, 12.3, 12.6 | Yes. 12.1 needs 12.0. 12.2 and 12.3 both touch invite approval: merge one, then update the other |
| 3 | 12.4, then 12.9, then 12.7 | No. All touch the payroll read. 12.7 is last because its merge is held |
| 4 | 12.5 | After step 2; it touches many screens. Can run beside step 3 |
| 5 | 12.8 | Last |
| 6 | Waves 2 to 6 | In wave order, after the trial notes |

- Database changes must sort after `20261224110000`, the latest applied. Give each its number just before merge, so none merges out of order.
- One merge at a time. Merging a database change updates production, so it merges only with CI green and reviews addressed.
- Run alongside: the launch items still open (lawyer's approval of legal documents, live billing keys, backup restore drill).
- The draft worker privacy notice mentions guards and cleaners. Give the lawyer the wider wording with the next revision.

## Owner decisions (answered 21 Dec 2026: the recommended answer to each)

Recommended answer first; the owner chose it in every case. Decision 14 was added later the same day.

1. **Approve building and merging wave 1 only?** Yes: build and merge each slice once CI is green and reviews are addressed, and
   12.7 only after you have checked its worked examples. Example words: "Approve Phase 12 wave 1, build and merge."
2. **Which organisation types first?** Charities, shops, factories, if you can reach one real one of each. Example: ask a shop
   manager you know to try sign-up after 12.1.
3. **Change what the product says it is?** Yes. `docs/PRODUCT.md` goes from "Nigerian SMEs with 10–500 shift-based workers" to
   "Nigerian organisations with 10–500 staff". Marketing pages change later, after the trial.
4. **Own words: fixed lists or anything typed?** Fixed lists. Example: you pick "Outlet"; nobody can type a sentence that then shows up
   in an email.
5. **Industry examples: guidance only?** Yes. Example: a factory reads "add a Night shift post" and adds it itself; nothing is made for it.
6. **Pay by rota at your own premises?** Per office, off by default, for existing and new companies. A factory switches its floor
   to "The rota"; its admin office stays on usual days.
7. **The extra 6th shift under rota pay?** Keep it, as client-site staff have today. Example: a 6th shift in a week pays one extra shift.
   Ask your accountant about 12-hour rotas.
8. **Rotation deduction at own premises?** Keep it off until the lawyer says yes. Example: a machine operator who misses a rota day is
   not automatically docked.
9. **Existing companies and the billing switch?** Leave it on for all of them and never switch it automatically, even if they have no
   invoices. Example: your pilot company sees no change.
10. **Salary matching when billing is off?** Keep it, under "Pay staff". Example: a shop uploads its bank statement and sees salaries
    marked paid. The cheaper choice is to drop it and mark pay by hand.
11. **Categories as labels only?** Yes, until an adviser answers. Example: marking someone "intern" leaves their tax as it was.
12. **Allow "not paid through Metalira"?** Yes, owner or HR, shown by name on every run. Example: a charity volunteer.
13. **Paid spend?** None without your own yes, with a cap each time. Wave 1 needs none: no live Lira test calls, no identity checks, no new
    paid service.
14. **Time and attendance by group (12.9)?** Yes: "build and merge 12.9, flag missed shifts only". Example: a salaried clerk whose group is
    off is never asked to clock in; a salaried guard who misses a shift is flagged, and HR decides.
