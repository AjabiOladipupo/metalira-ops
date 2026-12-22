# Digital ID card for employees

**Approval (owner, 22 Dec 2026):** "let's add digital ID card for employees / design one, and work on how it would be
added to each person's profile", then, after seeing the design: "Yes to all, build and merge the ID card / also, owner
should be able to download ID card in bulk so that the owner can go and print in bulk". Merge each slice once CI is
green and its security review is addressed.

Design: [cards](design/id-card/cards.png), [phones](design/id-card/phones.png), [person page](design/id-card/profile.png).

## The owner's decisions

1. Scanning a card shows the picture, name, job title, staff ID, company, the company's own phone number (if it
   has one saved) and the valid-until date. The employee reads a short notice first. The company's number is an
   addition to the list the owner saw: someone at a gate can call to ask.
2. The owner, a super admin and HR make, replace, renew, end and download cards. Never through Lira.
3. A card is valid for one year. HR renews it.
4. The card uses the company's own Main colour and its text colour (PDF.1), black by default.
5. It prints at normal ID card size (54 x 85.6 mm, portrait), one person or many at once.
6. It is off for every company until the company switches it on.

7. HR may add the picture for staff who don't use the app (owner, 22 Dec 2026: "Yes to all three", to "HR can add the ID
   card picture for staff who don't use the app"). HR takes the photo, for the ID card only; HR records that the person
   was told how it will be used; it never becomes their profile picture. Built in ID.1.

A card never shows the person's own phone number, home address, date of birth, NIN, bank details or a client's site.
Changing a profile picture later doesn't change the card. A card stops when the person leaves, when HR reports it lost
and when it is replaced. A card that isn't valid shows no name and no reason.

## Two slices

- **ID.1** (`slice/id-1-cards`, migration `20270103110000`): the switch, the tables, the "ID card" section on the person
  page, making one card or many, the card in the worker app (Me) and My time, and the public check page.
- **ID.2** (`slice/id-2-print`, migration `20270103120000`, only if it needs one): printing one card, and the bulk
  download for the owner, a super admin and HR: everyone, a department, a site or ticked people.

## How a card works (ID.1)

1. **Switch on.** Settings > ID cards, the owner or a super admin. Switching off stops every card's check at once and
   ends nothing: switching on again brings valid cards back.
2. **The employee reads the notice** in the worker app (Me > My ID card) or, for a linked manager, on My time, and the
   reading is recorded. No reading, no card.
   For someone who doesn't use the app, HR shows or prints the notice (People > ID cards > The notice) and records on
   the person's page that they gave it: who, when and which version.
3. **HR makes the card.** They look at the person's profile picture beside their name and confirm it is that person. The
   name, job title, department, staff ID and picture are copied onto the card at that moment.
   Someone with no profile picture: HR takes one for the card only.
4. **The employee has the card** on their phone, front and back, with a moving clock and a bigger code.
5. **Anyone scans it.** The public page says valid or not valid, worked out at that moment.

Making many: a page of pictures and names, up to 50 at a time, each one ticked by the person who looked at it. Nothing is
ticked for them. People who can't have a card yet are counted by reason: no picture, notice not read, no job title.

### Records

| Table | What it holds |
|---|---|
| `id_card_settings` | Insert-only on and off versions, who and when. No row means off. |
| `id_card_notices` | Insert-only readings of the notice, by version: `app` (they read it) or `given` (HR recorded giving it), and who recorded it. |
| `id_cards` | Insert-only: the copied name, job title, department and staff ID, the picture's file and source (`profile`, or `card` for one HR took), issued and valid-until dates, who confirmed the picture, the code's hash, the card's number for that person. |
| `id_card_events` | Insert-only, what stopped a card: `replaced`, `renewed`, `lost`, `ended`, `left`, `photo_removed`; actor, reason, and for an old card kept working, its last day (`keep_until`). |

**The card follows employment, not the login.** Blocking or removing somebody's sign-in leaves their card as it is: HR
stops the card too. Somebody whose last day is still ahead keeps a valid card until the end of that day.

One current card a person, plus at most one older card inside its 14 days, held by a lock on the person and checked in
the database. Both stop when the person leaves. RLS: owner, super admin, admin and HR
read (area People), an employee reads their own; only owner, super admin and HR write, through definers. Truncate guards,
9.2's deletion bypass, the company export and the person's own copy, the isolation registry and the audit log cover all
four. The audit log never holds the code, its hash or the picture's path.

### The code

- 26 characters (130 bits), worked out on the server from the card's id with a key only the server has. The database
  keeps only its SHA-256. Printing again gives the same code.
- The address is `https://ops.metaliratech.com/id/<code>`, 58 characters: a 33 x 33 QR code, so each square is about
  0.46 mm on the front of a printed card. A link in the older `<id>.<secret>` form would be much denser.
- The address comes from one server setting, `ID_CARD_CHECK_URL` (unset: the app's own address), never from the request
  (docs/OPERATIONS.md "The address on ID cards").
- If the server's key is ever changed, printed cards still check (the hash is what is looked up), but a code can't be
  worked out again. The app compares it with the hash first and says "Replace this card" rather than print a wrong one.

### The picture

- A copy made at issue in its own private bucket, `id-card-photos`, never the profile picture's file.
- **Changing** a profile picture leaves the card as it is. **Removing** it, by the person or by HR, ends the card at
  once and deletes the copy. The notice says so, and so does the Remove button while a card is valid.
- Any other end (lost, replaced, renewed, ended) deletes the copy straight away. After a person leaves or a card
  expires, the check stops at once and the daily documents job deletes the copy 30 days later.
- **A picture HR takes** goes through the same checks and clean-up as a profile picture (size, type by its first bytes,
  every hidden detail stripped) and straight into `id-card-photos`. Only for someone with no profile picture of their
  own (MLIDC), never for oneself (MLID5), never through Lira. When the person signs in later they see the card, the
  picture, the notice HR recorded, and "Remove the picture on my card", which stops every card of theirs. HR can do the
  same for someone who asks in person. After somebody had a picture removed (their profile picture by themselves, or a
  card's picture), HR adds one only after giving them the notice again (MLIDE).
- Pictures are kept as JPEG from ID.1 on, because a PDF can't hold WebP. A picture saved as WebP before that has to be
  added again before it goes on a card, so every card can be printed.
- A picture whose card was never made is deleted by the daily job once it is an hour old.
- **The profile picture notice changes.** It says today that a picture is never on "anything a client opens". That
  stops being true for someone with a card, so its next draft version (0.2) adds: "If your company gives you an ID card,
  it uses a copy of this picture. You read a separate notice first." No card uses a picture on the old notice alone:
  the card's own notice must be read.

### Who confirms

Nobody confirms their own picture while another owner, super admin or HR person could. A company's only one may, and the
card records it. Nobody records their own notice or adds their own picture for a card: they use the app.

## The public page: threats and answers

| Threat | Answer |
|---|---|
| Guessing codes to list staff | 130 random-looking bits; one lookup by hash; 30 misses an hour an address. |
| Learning that someone left, or lost a card | One answer for an unknown, ended, lost, replaced or expired card, a person who left, the switch off, and a suspended, banned or closed company. Same words, same status, no company name. |
| A code photographed or shared | It shows only what the card shows. HR reports it lost and the code dies. The page tells the checker to match the face. |
| A copied card used by someone else | The picture and "Check that the person in front of you matches this picture". |
| A screenshot shown as a card | The moving clock on the phone; the scan is the real check. |
| A fake card with a code to a fake site | The back prints the real address under the code. |
| Following someone by their scans | Scans of a working card aren't recorded at all. A miss keeps a keyed hash of the address, for up to two days. |
| The code leaking from the page | No referrer, no-store, noindex, no third-party scripts, no framing; the path is removed from error reports. |
| The picture outliving the card | It is sent inside the page, only while valid. It has no address of its own. |
| A stale "valid" | Nothing is cached; validity is worked out at each scan from today's records. |
| A flood of scans | The card is looked up first, and one that works is always answered, so nobody can block a gate or somebody's card. After 30 codes that don't work in an hour, an address gets "We couldn't check this card just now" for more of those, never "not valid". |
| A lookup that fails | "We couldn't check this card just now", never "valid" and never "not valid". |

The page is read by one function that only the server's secret key can call. It returns the picture's path to the server,
never to the browser.

**Left over, accepted:** anyone who holds a valid code sees what is printed on the card, and the host's own request logs
hold the address for as long as the host keeps them. Somebody who holds a valid code can open the page as often as they
like: a limit there would let them stop the real card.

## The card on the phone

The card opens offline from the last load, kept on that phone for that login only. It is removed at sign-out, and when
the app asks for sign-in because the session has ended. Offline it says "Last checked <time>" with a hollow dot, never
"Active", and it isn't shown at all more than 24 hours after the last check.

## Printing (ID.2)

- **Card size:** front and back as separate pages of exactly 54 x 85.6 mm, for card printers and print shops.
- **A4 sheets:** nine cards with cut marks; the backs mirrored so they line up when printed double-sided on the long edge.
- Files of up to 90 people (10 A4 sheets of fronts), numbered "1 of 4", with the count shown before downloading. Nothing
  is left out silently: the page counts who has no card and why, with a button to make the ones that can be made.
- Where: People > ID cards > Print cards (everyone, a department, a site or office, or ticked people), and "Print this
  card" on a person's page. The page names every card in every file, so a list that changes meanwhile loses nobody; a
  card that stopped since is counted on screen, never dropped silently. A working card whose picture doesn't load is
  left out of the file and named by staff ID (the first 20, then a count), and the others still print. So is one whose
  file isn't a picture inside.
- At most 60 files an hour a person (`id_card_download_allowed`, migration `20270103120000`). The counts go after a
  day, there and in the daily documents job. A file is made on request, sent in pieces because a full one is about 9 MB,
  and never stored or emailed. Pages need two-sided printing at 100% size.
- The gap between cards on a sheet is 4 mm, and the top colour runs 1.5 mm past each edge, so a cut slightly out leaves
  no white line. An SVG logo prints as the company's first letter, as on the other PDFs.
- Every download is in the audit log: who, when, which layout and the cards' ids, never a name or a code. A card's
  history on the person's page says when it was last downloaded to print: that means the file was made, even if the
  download then broke. **If a file or a laptop holding one is lost,**
  the audit row lists the cards to replace.
- The page says beside the button: "This file holds working cards. Send it only to your printer and delete it
  afterwards."
- **Follow-up, not built (security re-check, 22 Dec 2026):** the audit function takes `people.id_cards_downloaded` from
  any member's own direct call, so somebody could add a false "downloaded to print" line. It can't hide a real one,
  change a card or show anything. The fix is to refuse this action there, as pay exclusions already do.
- A test draws the PDF at 300 dots an inch and reads the code back at its real size.

## Owner decision (22 Dec 2026)

**The company's phone number stays:** "Yes, keep the company phone number on the card." It is printed on the back, and a
scan of a working card shows it, so a client can ring the company. It is the company's own number (Settings > Company),
never the person's, and it is left out when the company has none.

## Claude defaults, for the owner to confirm (22 Dec 2026)

1. An invalid card names no company and gives no phone number. The design picture shows both; they are left out because
   an unknown code has no company to name, so showing them would tell a stranger the card was once real. The page says
   "ask their company to confirm who they are, using a phone number you already have". Unknown and ended cards look the
   same (confirmed by the coordinator, 22 Dec 2026).
2. Lost ends the card at once, and an older one still in its 14 days with it (the screen says so). Renewing or replacing does too, unless the person making the card ticks "Keep the old
   card working for 14 days" (off by default), never past the old card's own last day.
3. Removing one's profile picture ends the card.
4. A job title, name, department or staff ID changed after issue doesn't change the card. The person page says "Details
   have changed since this card was made" with Replace card.
5. A valid card must have a job title; the department may be empty.
6. Someone who comes back after leaving needs a new card.
7. While a company is read-only nobody can make a card; checks, reporting lost and ending still work.
8. Admins see cards without the code to scan, and can't make, end or download them.
9. The back prints "Opens ops.metaliratech.com" under the code: four words the design doesn't have.
10. Only employees have cards. A manager with no linked employee record has none.
11. HR's own picture is only for someone with no profile picture; a replacement card can use HR's last picture again.
12. Moving the app to another web address would stop every printed card. The old address must keep forwarding.

## For the lawyer and the adviser

- A picture HR takes for staff who don't use the app, with HR's record that the person was given the notice: whether that
  record is enough, or a signature is needed.
- The ID card notice (draft 0.1) and the profile picture notice (draft 0.2), and the lawful basis for showing a picture
  and staff ID to anyone who scans the card.
- Whether 30 days is right for a leaver's card picture.
- Whether a licensed guard company's ID card must show something more, or be approved by a regulator.
