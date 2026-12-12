# Subscription model (proposal, 11 Dec 2026)

Status: **approved by the owner on 12 Dec 2026 ("go with the subscription proposal") and built in slice 9.4**
(docs/PHASE_9.md "What 9.4 built", where the open questions 4 to 10 are settled as Claude defaults under the owner's
delegation and the accountant's questions 1 to 3 are recorded as gaps in docs/RULES_NIGERIA.md). Prices are whole naira, so every figure is an exact kobo amount. Prices below are **before VAT**; whether
they are shown with or without VAT is a question for the accountant (open question 1).

## 1. Recommendation

Price **per active worker per month, plus a small company fee**, on four plans. Manager logins are unlimited on every
plan except Services. Lira is included with a monthly allowance; more can be bought in packs.

| Plan | Who it is for | Company fee a month | Per active worker a month | Lira questions a month (managers) | Annual (pay 10 months, get 12) |
| --- | --- | --- | --- | --- | --- |
| **Services** | Freelancers and small services companies (Freelancer pack), no shift workers | ₦15,000 flat | none (no workers) | 100 | ₦150,000 |
| **Workforce** | Companies that only need people, rosters, clock-in, timesheets, leave and payroll | ₦15,000 | ₦800 | 300 | 10 × monthly |
| **Operations** (recommended for most) | Guarding, cleaning and facility firms that also bill clients | ₦25,000 | ₦1,200 | 1,500 | 10 × monthly |
| **Complete** | Firms that want margins, costs, stores and projects | ₦45,000 | ₦1,600 | 4,000 | 10 × monthly |

Volume bands apply to the per-worker price on every plan: workers 1 to 300 at the plan rate, 301 to 1,000 at 80% of it
(₦640, ₦960, ₦1,280), and above 1,000 at 65% (₦520, ₦780, ₦1,040) or a quote.

**What each plan includes**

| Module | Services | Workforce | Operations | Complete |
| --- | --- | --- | --- | --- |
| Company setup, roles, custom roles, audit log | Yes | Yes | Yes | Yes |
| Clients, contracts, rate cards, quotes, jobs without a site, deposits | Yes | No | Yes | Yes |
| Invoicing, credit notes, collections from bank statements, receipts, WHT and VAT tracking | Yes | No | Yes | Yes |
| People and mapping, worker app (PWA), offline clock-in, selfies, geofence, crew clock-in | No | Yes | Yes | Yes |
| Rosters, office rosters, rotations, timesheets, leave, queries, probation, offboarding | No | Yes | Yes | Yes |
| Payroll: gross to net, payslips, bank file, statutory schedules, final pay | No | Yes | Yes | Yes |
| Patrol rounds, incidents, certificates and licences, client service report | No | No | Yes | Yes |
| Costs (logged costs only, no Revenue Layer) | Yes | No | Yes | Yes |
| Revenue Layer: labour cost, overhead, margins by site, client, contract and month | No | No | No | Yes |
| Materials store, rebillable costs on invoices | No | No | No | Yes |
| Projects (Phase 8) | No | No | No | Yes |
| Accountant pack download | Yes | Yes | Yes | Yes |
| Manager logins | 3 | Unlimited | Unlimited | Unlimited |
| Worker Lira (Phase 9.6 and 9.7, 30 questions a worker a month) | No | No | Yes | Yes |
| Lira business analysis (margins, losers, trends) | No | No | No | Yes |

A Services company that hires its first workers moves to Operations; nothing is lost.

**What one month costs a customer (before VAT)**

| Workers | Workforce | Operations | Complete | Operations per worker |
| --- | --- | --- | --- | --- |
| 20 | ₦31,000 | ₦49,000 | ₦77,000 | ₦2,450 |
| 100 | ₦95,000 | ₦145,000 | ₦205,000 | ₦1,450 |
| 300 | ₦255,000 | ₦385,000 | ₦525,000 | ₦1,283 |
| 1,000 | ₦703,000 | ₦1,057,000 | ₦1,421,000 | ₦1,057 |

For scale: a security company paying a guard the ₦70,000 national minimum wage pays ₦1,200 a month to run that guard's
roster, clock-in, timesheet, payslip and invoice line on Operations, under 2% of the wage.

### What counts as an active worker

A worker is counted in a billing month if they have **any** of: a clock-in, a timesheet day, or a payslip in a run
for that month. Managers who are not linked to an employee record are free. Ended, inactive and never-started workers
are free. This suits staffing and seasonal firms whose headcount moves month to month, and it means nobody pays for a
worker who left. The count is worked out by the database at the month's end and shown on Settings > Billing with the
names behind it, so the owner can check the bill.

### Lira

- Included on every plan with the monthly allowance above, shared by the company's managers and supervisors.
- More questions: **₦10,000 for 1,000**, valid for the month bought, bought by the owner on Settings > Billing.
- The safety caps stay as built and are not for sale: 20 an hour and 60 a day a person, supervisors 10 an hour and 30
  a day, 300 a day a company.
- Worker Lira (Phase 9.6 and 9.7) is included on Operations and Complete, capped at 5 questions a worker a day and 30
  a month as the owner decided. It costs Metalira about ₦9 a worker a month at expected use (section 2).
- When the allowance runs out, Lira says so and links to Settings > Billing. Nothing else stops.

### Trial

- **30 days of Complete, up to 50 workers, no card needed.** A 30-day trial covers one full 20th-to-19th pay cycle
  only if it starts near the 20th, so the trial can be extended once by 15 days from Settings > Billing (by the
  owner) to reach a first payday.
- A payroll run approved during the trial can be released, its bank file downloaded and its payslips published
  whether or not the company then pays.
- At the end the owner chooses a plan; with no choice the company goes to read-only (below).

### Missed payment, grace period and read-only

| Day after the due date | What happens |
| --- | --- |
| 0 | Invoice due. Email to every owner, inbox item on Settings > Billing. |
| 1 to 14 | **Grace period.** Everything works. Reminder emails on day 3, 7 and 12; a banner for owners and super admins only (never shown to workers or clients). |
| 15 onwards | **Read-only** until paid. |
| Paying | Full access back within minutes of Monnify's confirmed payment (webhook per CLAUDE.md rule 7). |

**Read-only means:**

- **Never deleted:** no data is deleted for non-payment. Deletion only follows a closed account (docs/PHASE_9.md owner
  decision 13: 3 months after closure, with the full export offered first).
- **Still works, so workers are never harmed:**
  - worker clock-in, clock-out and the offline queue keep recording, so a worker's hours are never lost;
  - workers can still read their payslips, leave balance and shifts, and send leave requests;
  - a payroll run already approved can still be released, its bank file downloaded, marked paid and its payslips
    published (never block a payroll already approved);
  - invoices already posted can still be downloaded, and bank statements uploaded and matched, so the company can
    collect money to pay Metalira;
  - the full data export (slice 9.2) and every download stay available;
  - Settings > Billing works.
- **Paused until paid:**
  - new payroll runs;
  - new invoices, quotes and credit notes;
  - adding or importing people;
  - publishing rosters;
  - Lira for managers;
  - client emails.
- Approving timesheets and leave keeps working (it decides workers' pay); a run prepared from them waits for payment.

A company that stays read-only for 12 months gets one email to every owner asking them to pay, export or close. Whether
the account is then closed (starting the 3-month deletion clock) is an owner decision (open question 6).

### Why this gives Metalira an edge

1. **One price replaces three tools.** A Nigerian guarding or cleaning firm today buys a payroll tool (₦500 to ₦3,000 a
   worker), a scheduling or guard tool priced in dollars ($2.50 to $15 a worker, ₦3,600 to ₦21,750 at ₦1,450/$), and
   invoices from spreadsheets or accounting software. Operations costs ₦1,050 to ₦2,450 a worker, all in naira, and also
   bills the client and matches the bank statement.
2. **Unlimited manager logins.** Deputy, When I Work and Connecteam charge per user; supervisors and line managers
   cost nothing extra here.
3. **Active workers only.** Staffing and seasonal firms do not pay for people who did not work that month.
4. **No SMS bill.** Notifications are email and in-app (CLAUDE.md rule 8). Competitors that text workers pass on ₦6 to
   ₦6.49 an SMS page.
5. **Built for Nigerian practice:** PAYE, pension, NHF, NSITF, ITF, WHT and VAT on invoices, bank files for the
   customer's own bank, statement matching, offline clock-in on cheap Android phones.
6. **Lira included**, with a clear allowance, where global tools sell AI as a premium tier.
7. **No setup fee and a 30-day trial** where SeamlessHR, TrackTik and Guardso quote by sales call or ask for 12-month
   commitments.

## 2. Cost to run

### Assumptions (checked 11 Dec 2026)

| Item | Figure used | Source |
| --- | --- | --- |
| Exchange rate | ₦1,450 to $1 (official NFEM about ₦1,390 on 8 Dec 2026; parallel about ₦1,480). A buffer above the official rate. | techeconomy.ng, withinnigeria.com daily rates, 1 to 9 Dec 2026 |
| Supabase Pro | $25 a month, includes $10 compute credit (one Micro), 250 GB bandwidth, 8 GB database disk. Small compute about $15, Medium about $60 (third-party calculator, confirm). Storage overage $0.125/GB disk. | supabase.com/pricing; makerkit.dev Supabase calculator |
| Vercel Pro | $20 a month: one deploying seat and $20 of usage credit; extra deploying seats $20; viewers free. | vercel.com/docs/plans/pro-plan |
| Resend Pro | $20 a month for 50,000 emails; $0.90 per extra 1,000. Scale $90 for 100,000. | resend.com/pricing |
| Sentry Team | $26 a month (annual), 50,000 errors. | sentry.io/pricing |
| Lira, managers | $0.34 for 119 questions on Claude Haiku 5.5 (owner-approved live check, 5 Dec 2026) = $0.0029 a question. **Planned at $0.004 (₦5.80)** for longer chats. OpenRouter lists Haiku 5.5 at $0.10 per million input tokens and $0.50 per million output tokens (prompts under 100,000 tokens). | Project record; openrouter.ai/anthropic/claude-haiku-5.5 |
| Lira, workers | A cheaper model, 300 output tokens and 3 tool steps a question: **planned at $0.001 (₦1.45)** a question. Expected use 6 questions a worker a month (20% of the 30 cap); worst case 30. | docs/PHASE_9.md slice 9.6 |
| Monnify | Cards and USSD: 1.5% capped at ₦2,000 a transaction. Bank transfer: 1.5% capped at ₦2,000, with a ₦500 flat option shown on the same page. Rates are before VAT, so 7.5% VAT on the fee is added. Modelled at the worst case: 1.5% capped at ₦2,000, plus VAT. | monnify.com/pricing; support.monnify.com pricing article |
| Per-worker running cost | ₦50 a worker a month for database, compute, selfies (about 3 MB a worker a month, kept 90 days), bandwidth and email. The measured parts are smaller (email about ₦4, selfie storage under ₦1); the rest is a buffer for compute growth. | Estimate |

### Fixed platform cost (shared by all customers)

| Item | At launch (about 30 customers) | At about 100 customers |
| --- | --- | --- |
| Supabase Pro + compute | $25 + $50 (Medium) | $25 + $110 (Large, confirm) |
| Vercel Pro, 2 seats + usage | $60 | $80 |
| Resend | $20 (Pro) | $60 |
| Sentry Team | $26 | $26 |
| **Total** | **$161 (about ₦233,000)** | **about $300 (about ₦435,000)** |
| Share per customer | ₦7,782 | ₦4,350 |

Not included and worth budgeting: Supabase point-in-time recovery for payroll data (an add-on, about $100 a month for
7 days; confirm on supabase.com), a support inbox and people's time. **Two Operations customers with 100 workers each
(₦290,000) cover the launch fixed cost.**

### Cost and gross margin per customer (Operations plan, per month)

Typical use: 400, 1,000, 2,000 and 4,000 manager questions at 20, 100, 300 and 1,000 workers (capped at the plan's
allowance), worker Lira at 6 questions a worker. Worst case: the whole Lira allowance used and every worker asking 30
questions. Margins include the fixed share at 30 customers.

| Workers | Price | Running (₦50 × workers) | Manager Lira | Worker Lira | Monnify fee (with VAT) | Cost, typical | **Margin, typical** | Cost, worst case | Margin, worst case |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 20 | ₦49,000 | ₦1,000 | ₦2,320 | ₦174 | ₦849 | ₦12,125 | **75%** | ₦19,201 | 61% |
| 100 | ₦145,000 | ₦5,000 | ₦5,800 | ₦870 | ₦2,150 | ₦21,602 | **85%** | ₦27,982 | 81% |
| 300 | ₦385,000 | ₦15,000 | ₦8,700 | ₦2,610 | ₦2,150 | ₦36,242 | **91%** | ₦46,682 | 88% |
| 1,000 | ₦1,057,000 | ₦50,000 | ₦8,700 | ₦8,700 | ₦2,150 | ₦77,332 | **93%** | ₦112,132 | 89% |

### All plans, typical and worst case (fixed share at 30 customers)

| Plan | 20 workers | 100 workers | 300 workers | 1,000 workers |
| --- | --- | --- | --- | --- |
| Workforce | 64% (62%) | 82% (78%) | 89% (84%) | 90% (85%) |
| Operations | 75% (61%) | 85% (81%) | 91% (88%) | 93% (89%) |
| Complete | 84% (56%) | 89% (79%) | 93% (88%) | 94% (91%) |
| Services (flat ₦15,000) | 41% at 30 customers, 64% at 100 customers, 93% before the fixed share | | | |

Worst case in brackets. Small companies carry most of the fixed share; above about 100 workers every plan is above 78%
even in the worst case. Services is a low-cost entry plan whose margin rises with the number of customers; its own
running cost is about ₦1,040 a month (₦580 Lira, ₦260 Monnify with VAT, ₦200 running).

**Lira top-up packs:** ₦10,000 for 1,000 questions costs ₦5,800 at the planning rate (₦2,900 at the measured rate), a
margin of 42% to 71%.

**Exchange-rate risk:** almost every cost is in dollars and every price in naira. At ₦2,000 to $1, Operations at 100
workers falls from 85% to about 80%. Recommend a yearly price review (each January), with 60 days' notice, and keeping
running cost under 20% of revenue at every size.

**Cash timing:** business customers will usually deduct 2% WHT (docs/RULES_NIGERIA.md "Metalira's own subscription");
Metalira then waits for the WHT credit note. It is a tax credit, not a cost, so it is left out of the margins.

## 3. Competitors (checked 11 Dec 2026)

Most vendors no longer publish prices, and several figures below come from review sites, not the vendor. Treat
"third-party" rows as indicative and get quotes before quoting them in sales material. Never name competitors' prices
on Metalira's marketing pages.

| Product | How it is priced | Published price | Free plan and trial | What the tiers include | Source |
| --- | --- | --- | --- | --- | --- |
| SeamlessHR (Nigeria) | Per employee, by quote | Not published. 2022: ₦2,000 (Pro) and ₦3,000 (Premium) a worker a month, minimum 20 employees (out of date). | No public trial | Lite (core HR, self-service, leave, payroll), Core (+ performance, requisitions), Advantage (+ time and attendance), Custom | assistant-catalog review page; techpoint.africa/2022/09/29/hr-solutions-nigeria-2022-nigeria |
| PaidHR (Nigeria) | Per employee; payroll and HRIS free, charged when payroll is paid out through PaidHR | No figures published | Free core | Payroll, HRIS, PaidHiring (ATS) | paidhr.com/blog/paidhr-pricing |
| Workpay (Africa) | Per employee; Launch, Grow, Outsource | One "$320" figure on the page, unclear; third-party: $4 a user a month for local HR and payroll (unverified) | Not stated | HR, payroll, EOR | myworkpay.com/pricing; linktly.com Workpay review |
| Bento Africa (Nigeria) | Per employee | ₦100 an employee (CEO quoted, Jan 2025 news report; company under LIRS and EFCC investigation, allegations denied) | Not stated | Payroll with remittances | techcabal.com/2025/01/27/bento-africa-investigation |
| SmartHR (Nigeria page) | Company fee + per employee | Starter ₦13,700 + ₦700 a worker; Professional ₦68,500 + ₦2,100 a worker (rates pinned May 2026) | Not stated | HR, payroll, Nigerian payslips and PAYE | africa.smarthr.co.ke/pricing/nigeria |
| Nigerian payroll-only tools (HRPayHub, CloudVisualPayroll, roPay) | Per employee | ₦499 to ₦950 a worker a month | Varies | Payroll only | hrpayhub.com blog; visualhr.com; cloudenly.com |
| Market range (Nigerian SME guides) | Per user | "₦2,000 to ₦5,000 a user a month" for HR and payroll | | | moniestack.com and anoorehr.com 2026 guides |
| Zoho People | Per user, USD; naira pricing for Nigeria exists (2020 launch: from ₦7,800 a user a month for the suite, out of date) | $1.50, $2, $3, $4.50 a user a month | Free trial | HR only, no Nigerian payroll | capterra.com/p/110931/Zoho-People/pricing; techbuild.africa |
| Sage (Nigeria) | By quote | "Contact us for custom pricing" | | Payroll | sage.com/en-ng/payroll-software |
| Remita payroll | Per transaction price chart, not public | Not found | | Payroll file and payment | support.remita.net |
| Termii (add-on SMS) | Prepaid per SMS | Market rate ₦6 to ₦6.49 an SMS page after the Jan 2025 tariff rise; platform from $25 a month | | SMS, WhatsApp | sent.dm Nigeria SMS pricing; usagepricing.com Termii |
| Connecteam | Flat for the first 30 users per hub, then per user | Operations hub: Basic $29, Advanced $49, Expert $99 a month (annual) for 30 users; extra users about $0.80, $2.50, $4.20 (sources differ) | Free for under 10 users; 14-day trial | Time clock, scheduling, forms; payroll US only | capterra.com/p/153140/Connecteam/pricing; dupple.com/pricing/connecteam |
| Deputy | Per user | Lite $5, Core $6.50, Pro $9 a user a month; HR add-on $2; minimum $30 an invoice | Trial | Scheduling, time and attendance; no Nigerian payroll | capterra.com/p/167811/Deputy/pricing; deputy.com/au/pricing |
| Homebase | Per location | Basic free (1 location, about 10 employees), Essentials $30, Plus $70, All-in-One $120 a location a month; US payroll add-on about $49 + $6 a worker (unverified) | Free plan | Scheduling, time clock, hiring; US payroll | capterra.com/p/153076/Homebase/pricing; joinhomebase.com/pricing |
| When I Work | Per user | Essentials $2.50, Pro $5, Premium $8 a user a month; time and attendance extra ($1.50 to $2, sources differ) | 14-day trial, no free plan | Scheduling, team messaging, time clock | wheniwork.com/pricing; capterra.com/p/121248/When-I-Work/pricing |
| TrackTik (guard management) | By site and modules, 12-month minimum | Not published; third-party: $78 a site a month | No | Guard tours, reports, scheduling, billing | softwareadvice.com TrackTik profile; trackforce.com blog |
| Silvertrac (guard management) | Per device | $249 a month for up to 10 devices, or from $50 a device (sources differ) | Not stated | Patrols, incidents, reports | capterra.com/p/135436/Silvertrac-Software/pricing; sourceforge.net |
| Guardso (guard management) | Company fee + per guard | Standard $50 a month + $15 a guard; Enterprise 150+ guards by quote, 12-month commitment (third-party) | Not stated | Scheduling, guard tours, incidents | softwareadvice.com/physical-security/guardso-profile |

**Where Metalira sits.** Operations at ₦1,050 to ₦2,450 a worker sits inside the Nigerian HR and payroll range
(₦500 to ₦5,000), well below global scheduling and guard tools ($2.50 to $15 a worker, ₦3,600 to ₦21,750), and is the
only one in the list that also prices client contracts, invoices clients and matches the bank statement. Workforce at
₦700 to ₦1,550 a worker meets SmartHR's Starter on price while adding rosters and offline clock-in.

## 4. Open questions

**For the accountant**

1. **VAT status and display.** docs/RULES_NIGERIA.md says Meta Lira Technology LTD charges no VAT while unregistered and
   under ₦100m turnover and ₦250m fixed assets, and recommends voluntary registration; docs/PHASE_9.md decision 10 says
   VAT applies. Confirm Metalira is registered (or registering) before the first invoice, and whether prices on Settings
   > Billing and the sign-up page are shown before VAT ("₦1,200 + VAT") or including VAT. This proposal assumes before
   VAT for business buyers.
2. **WHT on the subscription.** Confirm 2% (or 5% if bundled with support), and how Metalira handles a card payment
   through Monnify, where the customer cannot deduct WHT. Options: accept full payment by card; or let annual customers
   pay by transfer net of WHT against a Metalira invoice and upload the WHT credit note.
3. **Lira top-up packs and the trial:** any VAT point on prepaid question packs, and on a free trial period.

**For the owner**

4. **Prices.** Accept the four plans and prices, or move the Operations worker rate (₦1,000 to ₦1,500 keeps margins
   above 75% at 100 workers).
5. **Founding customers.** A discount for the 3 pilot companies and the next 10 (for example 30% off the first year
   in return for a case study). Not in the figures above.
6. **Long non-payment.** After 12 months read-only, close the account (starting decision 13's 3-month deletion clock)
   or keep it read-only indefinitely.
7. **Annual billing.** Annual customers prepay the company fee and a committed worker count; extra active workers are
   billed monthly in arrears at the plan rate, with no refund for fewer. Confirm.
8. **Payment methods.** Monnify card and transfer only, or also a plain bank transfer to Metalira's own account against
   an invoice for large annual customers (lower fee, WHT easier).
9. **Price review.** A yearly review each January with 60 days' notice, given the dollar costs.
10. **Services plan.** ₦15,000 flat with 3 manager logins, or ₦12,000 as a cheaper entry (margin at 30 customers
    falls from 41% to 27%).

**Figures to confirm before launch**

- Monnify's transfer fee in the live dashboard (1.5% capped at ₦2,000, or ₦500 flat) and whether VAT is added.
- Supabase Small, Medium and Large compute prices and point-in-time recovery on supabase.com/pricing.
- The worker Lira model's price once chosen (it must be a zero-retention endpoint; see the OpenRouter note in
  docs/PHASE_9.md slice 9.7).
