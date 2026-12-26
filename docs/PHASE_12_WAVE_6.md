# Wave 6: buying and paying suppliers

Plan, 26 December 2026, for the owner's review. **Nothing is built until the owner approves it.**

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

## 4. Tax: what waits for the accountant

Rates already given for contractors (RULES_NIGERIA.md "Withholding tax on contractor payments") are offered for the
services and goods they cover. **No other rate is guessed.** For any other bill the preparer types the tax amount,
or chooses none and says why, and the approver sees it. VAT is typed from the bill and paid to the supplier in full.

Questions:

1. Do the contractor withholding tax rates and rules apply to supplier bills for goods and services?
2. What rates apply to other common bills, such as rent, and which bills have no withholding?
3. Is tax deducted when the bill is recorded or when it is paid, and how on part payments?
4. When must a company withhold VAT from a supplier's bill, and where and by when does it send it?
5. Should the app record VAT paid to suppliers to set off against VAT charged? Which purchases qualify?
6. The small-company exemption (₦2 million or less a month): is that before VAT, what happens to earlier payments
   once it is passed, and can a professional services firm count as small?

The wave can be built before the answers. Anything an answer changes is updated after.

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
