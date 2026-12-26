# Wave 6: buying and paying suppliers

Plan, 26 December 2026. **Approved by the owner the same day** ("Yes to your recommendations. Build wave 6, and merge
each slice when its tests and reviews pass. Each merge may update the live database."). All eight recommended
answers in section 6 apply.

The owner chose 6.2 Purchase requests and 6.3 Supplier bills. 6.1 (accounting export), 6.4 (Google and Microsoft
staff accounts) and 6.5 (connection for other software) wait until the owner asks. The supplier file a company
uploads lists **suppliers still to be paid**.

## 1. What your customers get

| They can | Example |
|---|---|
| Ask to buy something and get a yes or no | A supervisor asks for 20 pairs of boots, about ₦300,000 |
| Keep a list of suppliers and their bills | Ade Uniforms, invoice 0142, ₦322,500, due 15 January |
| Upload the list of suppliers to be paid | The Excel sheet Finance already keeps |
| Have a second person check before money goes | A changed account number is stopped and shown |
| Get a payment file for their own bank | Upload it to the bank; Metalira never moves money |
| See what was spent | A paid bill appears in Costs once |

## 2. Rules for all of it

- Off until the company switches it on.
- Metalira never holds or moves money. The company uploads the file to its own bank.
- Nobody approves their own request, bill, supplier account or payment file.
- Account numbers are encrypted and shown as their last four digits.
- Money is kept in kobo. Approved and paid records are never edited, only reversed.
- Lira gets nothing new. No paid services. Branch-limited managers see none of it.

## 3. The slices, in build order

S, M and L mean small, medium and large.

### 6.2 Purchase requests (M)

- A manager says what, why, about how much, by when, and may attach a quote (PDF or photo, 10 MB).
- **First approval:** the person the owner picks (an operations manager, Finance, admin or owner).
- **Final approval:** the owner, on every request whatever the amount.
- The owner's own request is decided by the first approver alone.
- Changing an approved request sends it back to the start. A no needs a reason.
- No money moves and nothing is paid from a request.
- Review: security.

### 6.3a Suppliers and bills (M)

- A supplier list and their bills, entered by hand, with the invoice attached. A bill may point to an approved
  purchase request.
- **Built on contractor payments (3.10)**, which already has payees, second-person approval of bank accounts with a
  72-hour wait, withholding tax, and a bank file. One list of people you pay who are not staff, so an account is
  checked once.
- Possible repeats (same supplier and invoice number, or same amount and date) are warned.
- Review: security and money.

### 6.3b Approving and paying bills (M)

- A second person approves each bill for payment, then a bank file is made from approved bills, downloaded, and
  marked paid or voided. Part payments are recorded.
- A paid bill becomes a cost once.
- Review: security and money.

### 6.3c Uploading the list of suppliers to be paid (L)

- Excel or CSV. No PDFs or photos.
- The company matches its columns once (supplier, amount, invoice number, due date, bank, account number, tax);
  the choice is remembered.
- A preview shows every row as ready, needs a fix, or a possible repeat. Nothing is created until confirmed.
- An account number that differs from the one on record is never applied by an upload: it goes to a second person
  like any bank change.
- A new supplier's account needs the same approval, so their first payment waits.
- The uploaded file is read and not kept. At most 500 rows.
- Review: security and money.

### 6.6 Final check

A security and money review of the wave together, and a comparison of the live database with the code.

## 4. Tax

The accountant's answers (26 Dec 2026, with the follow-up the same day) are in RULES_NIGERIA.md "Supplier bills:
the accountant's answers".

| Bill | Resident | Non-resident |
|---|---|---|
| Consultancy, professional, technical, management, commission, brokerage | 5% | 10% |
| Royalties, interest, directors' fees | 10% | 10% |
| Construction (roads, bridges, buildings, power plants) | 2% | 5% |
| Installation, support and other services | 2% | 5% |
| Goods or materials from someone other than the maker | 2% | none |
| Goods from the maker, goods over the counter, utilities and telecom, insurance premiums | none | none |
| Rent of land or buildings | 10% | 10% |
| Something else | the preparer types the tax, or none with a reason | the same |

Doubled without a tax number, at most 20%. A mixed design and construction invoice is two bills. Tax is taken when
the bill is paid, in proportion on a part payment. VAT is typed from the bill and paid to the supplier, except a
non-resident supplier's, which the company pays to the tax authority by the 21st of the month after payment
(self-account). Companies appointed to withhold VAT are not handled. Each bill records whether its VAT can be claimed (VAT registered,
invoice from 2026); a paid bill's cost leaves that VAT out, and nothing is netted against VAT charged. 6.3b adds a
monthly download of VAT paid to suppliers with that mark. The small-company exemption is not built.

## 5. For the lawyer

A supplier who is a person has personal data here (name, account number, tax number). The privacy texts should name
suppliers and contractors (docs/legal/README.md item 14 already lists contractors).

## 6. Decisions for you

Each has my recommendation first.

1. **First approver: one named person, or a role?** A named person. The owner can change it at any time, and
   requests already waiting move to the new person.
2. **Only one owner, who is also the first approver, raises a request:** it is recorded as the owner's own, marked
   "no second approver". No money moves on a request. (The other choice: it waits for a second owner.)
3. **Who can raise a request?** People with a manager login. (The other choice: workers too, in the phone app.)
4. **Who approves a bill for payment and the bank file?** The owner or Finance, never the person who prepared it, as
   for contractor payments. The request's two approvals are about buying; this one is about money leaving.
5. **Must every bill have an approved request?** No, but the company can switch that on. Rent and utilities
   usually have none.
6. **What a paid bill counts as in Costs:** the whole amount including VAT, until the accountant answers question 5.
7. **Who sees it:** owner, super admin and Finance see everything. An operations manager sees requests and bills,
   never account numbers. Others see only their own requests and any they approve.
8. **Which plans?** All plans, at no extra charge.

## 7. What I need from you

- Your answers to section 6 ("yes to your recommendations" is enough), and whether to merge each slice when its
  tests and reviews pass.
- A sample of the supplier list you expect companies to upload, with made-up names and account numbers. It can be
  sent before 6.3c.

## What 6.2 built

Migration `20270119100000_purchase_requests.sql`. Purchases (`/app/purchases`), Settings > Buying, a Home row and the Inbox, help page `purchase-requests`.

- **The switch for the whole wave:** `organisations.buying_enabled`, off until an owner, super admin or admin turns it on (`set_buying`). Area Costs. All plans, Services included; no plan guard and no read-only subscription guard (a request is a record, no money moves). Later slices call `private.assert_buying_on`, and `private.purchase_request_is_approved` for a linked request.
- **First approver:** one person an owner picks from operations managers, Finance, admins and owners who can see Costs. Requests can't be sent until one is chosen. Waiting requests follow a change of person; if that person leaves, they wait until an owner picks another.
- **Then an owner.** The owner's own request is decided by the first approver alone. A sole owner who is also the first approver: recorded as approved and marked "no second approver".
- A change makes the next version and starts again. The history is insert-only. A no needs a reason.
- **Who sees:** owner, super admin, Finance, operations manager and the first approver see all; others their own and ones they decided. Change history rows are for owners and super admins only. No inbox notices or emails: managers see a waiting request on Home and in the Inbox.
- Nothing is offered to Lira or to a branch-limited manager. Quotes are in the private `purchase-quotes` bucket, checked from their bytes, opened by a 60-second link, and included in the company export. Uploads no request carries are deleted after a day.

Defaults taken (the owner may change any):

1. Only an owner (not a super admin) picks the first approver.
2. An operations manager or HR request is like any other; when the first approver raises, it goes straight to an owner.
3. When an owner is the first approver and there is a second owner, a manager's request needs both owners; with one owner, that one approval is enough.
4. When an owner who is also the first approver raises and there is another owner, the other owner decides.
5. The requester may take a request back while it waits or after approval.
6. Limits: ₦1,000,000,000 a request; needed by up to 2 years ahead; 30 sends and 30 quote uploads a person a day.
7. Not in a person's own data copy: a request belongs to a manager login, not an employee record.


Security review fixes (same migration): no turn once the requester has left the manager team, or while Buying is off; a request sent by an owner who no longer is one goes the ordinary way; `private.purchase_request_is_approved` follows the same rule (such a request may still read "Approved" on screen); a first approver who is removed or no longer qualifies is forgotten; a reason for a no is one line of at least 3 characters.

## What 6.3a built

Migration `20270119110000_supplier_bills.sql`. Screens: Costs, Supplier bills (`/app/costs/bills`) and Suppliers
(`/app/costs/suppliers`). Nothing is approved or paid here.

- **One payee list:** a supplier is a contractor (3.10) row. Bank accounts use the contractor request and
  decision functions unchanged (second approver, 72 hours); they now also run while buying is on with contractor
  payments off. Contractor payments themselves still need their own switch.
- **Who:** owner, super admin, Finance and operations manager read and record bills and add suppliers (area
  Costs). The operations manager sees only whether an account is ready. HR, admins and Lira see no bills; admins
  don't see them in the change log.
- **Bills:** never edited or deleted. A waiting bill's VAT mark can change; a wrong bill is cancelled with a
  reason. Possible repeats are a warning. The database works out the tax; "Something else" is the only kind the
  preparer types. Kept for 6.3b: status, everyone who wrote the bill (`touched_by`, to refuse their approval),
  net of tax, VAT claim mark.
- **Invoice file:** private bucket `supplier-invoices`, optional (the 6.3c list has none), 50 uploads a person a
  day, unused uploads swept daily, in the company's data export.
- **Switch and purchase requests:** 6.2's Buying switch. A bill may point to an approved purchase request
  (`private.purchase_request_is_approved`, several bills may share one). Settings > Buying: "Every supplier bill
  needs an approved purchase request" (owner, super admin, admin; off by default).

Defaults chosen here, for the owner to change:

1. The tax rate is the one in force on the day the bill is recorded.
2. "Something else" lets the preparer type the tax or give a reason for none; no other kind can be overridden.
3. A mixed invoice is two bills; the second shows the repeat warning.
4. The invoice file is optional; VAT then starts as not claimable. A file can't be added later (cancel and enter
   again).
5. An operations manager adds a supplier but can't change one (a new name asks for the account again).
6. All plans. Bank accounts sit in the Payroll area (3.10), so where Pay staff is off or a role hides Payroll, bills
   can be recorded but accounts can't be entered. 6.3b has to settle this before anything is paid.

## For 6.3b (from the 6.3a reviews)

- Refuse approval and the bank file when the supplier's name, tax number, residency or tax authority differ from
  what the bill recorded.
- Check the tax rate again when the bill is paid.
- Check a linked purchase request is still approved (it can be taken back after the bill is recorded).
- Warn when the same invoice, or the same supplier, also has a contractor payment.
- A non-resident's VAT is never in the bank file (`net_kobo` leaves it out); list it (`vat_to_remit_kobo`) with
  its date, the 21st of the month after payment.
- The small-company exemption is not built.

## What 6.3c built

Migration `20270119130000_supplier_upload.sql`. Costs, Supplier bills, "Upload a list of suppliers to be paid"
(`/app/costs/bills/upload`), for the same roles as typed bills.

- Excel (.xlsx) or CSV, up to 500 rows and 1.5 MB. The file is read in memory and stored nowhere. Its cells stay in the
  person's browser until they confirm.
- Columns are matched once and remembered per company (`private.supplier_upload_columns`, titles only).
- A column saying paid, balance or outstanding stops a row with anything paid or a different balance; the balance is
  never used as the amount. Where the titles leave the amount column in doubt, the person chooses it. An Excel
  number is rounded half up to the kobo, with a note when that is more than the file format's own noise.
- Each row shows as ready, needs fixing or possible repeat (same supplier or name, and the same invoice number, or the
  same total and date, on record or earlier in the file). Ready rows are ticked; repeats aren't.
- Confirm is one database call, all or nothing, through the same functions as a typed supplier, account and bill
  (`add_supplier_upload`). A second press saves nothing twice.
- A new or different account is only a request: a second person approves it and it waits 72 hours. The account on
  record stays. Only an owner or Finance's upload saves accounts (with Payroll shown); an operations manager's upload
  ignores them and isn't told whether they match.
- Tax: nothing is guessed. A kind of work in the file is used only when it is exactly one of the app's names; otherwise
  the person picks it, per row or for all rows. For a new supplier they also pick company or individual, residence and
  State. "Something else" asks for the tax or a reason, as on the form.
- Nothing is offered to Lira. A change-log entry records the counts.

Defaults taken (the owner may change any):

1. The amount column is the amount before VAT; VAT is its own column, or none.
2. A date the file lacks is typed once for all such rows; it is never assumed.
3. The account name is the supplier's name when the file gives none.
4. VAT from an upload is not marked claimable (no invoice attached); it can be marked on each waiting bill.
5. A supplier's existing tax number is never changed by a file.
6. Dates are read as 31/01/2027 or 2027-01-31.

For 6.3b: a supplier with an account change waiting still has the old account on record, so show the waiting change
before paying.

No real sample of a company's list has been seen: the column names guessed are common ones.

## What 6.3b built

Migration `20270119120000_supplier_payments.sql`. Screens: the bill page (approve, reject, warnings, payments),
`/app/costs/bills/pay` and `/app/costs/bills/tax`. Registry entries `bills.*`, all `agent: false`.

- **Approve:** an owner or confirmed Finance who never recorded or changed the bill. Refused while the supplier's
  name, tax number, residency or tax authority differ from the bill, its purchase request isn't approved, today's
  tax rate differs, or no account is past its 72 hours. A rejection needs a note.
- **Bank file:** the contractor file's format and account checks; an owner or confirmed Finance who never recorded
  or changed any bill in it. Download, void, mark paid and "the bank didn't pay" follow 3.10. The same checks run
  again when the file is made.
- **Parts:** tax and VAT are split in proportion to what is paid, half up to the kobo; the last part takes the rest.
- **Costs:** each paid part is one overhead cost ("Supplier bills", "Supplier bill paid", no supplier name), dated the
  day paid: amount before VAT, plus VAT that can't be claimed. It is reversed only by "the bank didn't pay".
- **To send:** tax withheld by authority and non-resident VAT, by month paid, due the 21st of the next month; CSVs
  of that and of VAT paid to suppliers with its claimable mark.
- **Warnings, never blocks:** the supplier also has contractor payments; bills on one purchase request come to more
  than its estimate.
- **Pay staff or billing off:** neither blocks supplier accounts or payments (tested). A custom role that hides
  Payroll can record bills, but can't enter accounts, approve, reject, stop or pay them, and the screen says so.
- **The bank didn't pay:** the bill goes back to waiting for a fresh approval. Whoever recorded it joins everyone
  who wrote the bill, so they can neither approve it nor make its next file. Refused while the bill is in an open file.
- **Part paid and can't be paid:** the message says to stop the bill and record only the unpaid part, with the amount
  before VAT and the VAT. The repeat warning includes stopped bills with money paid on them.
- **Said after the month ended:** that month's tax and VAT lists and CSVs add a line, "Listed before, not paid by the
  bank. If you already sent it, take it off the next payment."
- **Open owner decision:** the person who entered a supplier's bank account may approve that supplier's bill and make
  its file. Nothing is blocked; both screens say "Account entered by <name>", with a warning when that is the reader.
  Block it?

Defaults chosen here, for the owner to change:

1. The tax rate is re-checked at approval and when the file is made, not changed: if it differs, the bill is
   cancelled and entered again. A typed tax is kept as typed.
2. Once a file is made, later changes to the supplier, request or rate don't stop it; void it if needed.
3. A part is at least ₦1 and leaves at least ₦1.
4. An approved bill that should not be paid is stopped by an owner or confirmed Finance with a reason; what was
   paid stays in Costs.
5. A bill with nothing to pay after tax, or over ₦10 billion, can't be approved.
6. Costs from bills are not tagged to a site or project.
7. Entering a supplier's account doesn't stop someone approving or paying its bills (the open decision above); the
   account still has its own second approver.
8. No emails or inbox notices.

## What 6.6 built

Final-check fixes. Migration `20270119140000_wave6_signoff.sql`.

- **Counted twice (warnings only, no accounting change):** paying a supplier bill adds it to Costs. Both help pages
  (supplier bills, costs), Log a cost (only while Buying is on) and Pay approved bills say not to log it on Costs
  too, and that receiving it into Stores and issuing it to a site counts it a second time.
- **Upload preview:** a row is marked a possible repeat, so left unticked, when the supplier has a contractor payment
  (waiting, approved, in a file or paid, not bounced) with the same amount before VAT, or with that invoice number in
  its description. Only for people who may read contractor payments.
- **HR:** reads a payee and its account changes only while contractor payments are on, or when the payee has
  contractor payments. Others read as before.
- **A purchase request whose requester is no longer a manager:** an owner can turn it down with a reason. Nobody can
  approve it.

Accepted as they are: an open supplier bank file can't be closed while Metalira support has Costs switched off.

Open for the owner:

1. Should a bill say where its cost counts (a site, a client, or stores)? Today it is an untagged overhead.
2. May the person who entered a supplier's bank account also approve that supplier's bill and pay it? Today they may,
   and the screen says who entered it.
