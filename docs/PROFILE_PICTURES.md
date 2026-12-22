# Profile pictures

Owner, 22 Dec 2026: "I want people to be able to upload their pictures as profile picture. Do the above now",
then "Yes, put the bell fix and profile pictures live". Branch `slice/profile-photos`, migration
`20270101110000_profile_photos.sql`.

## What was built

- **Adding one.** Managers: account menu > Your account > Profile picture. Workers and supervisors: worker app >
  Me. The person reads a short notice once, chooses a picture (or takes one on a phone), moves and zooms a square,
  and saves. The browser makes it 256 by 256 pixels before it is sent, so a 12-megapixel photo uses little data.
- **Where it shows**, in place of the initials or the drawn face: the top bar, People and a line manager's team,
  the employee page and side panel, Settings > Team, project managers and assignees, and the worker app's Home
  and Me. Never on PDFs, emails, client links or public pages, except as the copy on an
  ID card once HR has made one (the card's print file and its public check page, docs/ID_CARDS.md), and Lira's model never gets it.
- **Who sees it:** a signed-in person in the same company who can already read that person's record or place in
  the team. `profile_photos_select` asks the policies on `workers` and `memberships`, so it can't drift from them;
  the Storage policy asks `profile_photos`. One read and one signing call a page, links last 10 minutes.
- **One picture for both logins.** A manager login linked to an employee record (MC.1) and that record show the
  same picture, the newest one. If the record ends while the manager login stays, the picture stays on the login
  alone; after an unlink the record's data copy no longer holds it.
- **Removing someone else's:** owner, super admin, admin and HR, with a reason the person sees. Nobody can add one
  for another person.
- **Safety.** The server reads the first bytes (JPEG, PNG or WebP; never SVG), the size (100 KB) and the pixels (64
  to 512 a side), then drops everything but the picture: location, camera, comments, thumbnail and colour profile. A JPEG with
  a restart marker outside a scan, or two frame headers, is refused, so no file can hide its real size. The file goes to
  the private bucket `profile-photos` as `<company>/<random id>.<type>`, written by the server only. No image
  library was added.
- **History.** `profile_photos` and `profile_photo_notices` are insert-only (the picture's row only moves forward).
  The audit log says who added, replaced or removed a picture and when, never the file's path.
- **Clean-up.** The file goes when a picture is replaced or removed. The existing daily documents job deletes
  leavers' pictures, uploads that were never finished and any file a request failed to delete.
- **Copies of data.** The person's own copy has their picture. The company export leaves the bucket out, as it does
  selfies, and its README says so. A company's deletion (9.2) takes the bucket and both tables.
- **Lira:** none (`agent: false`; the database refuses with MLPH0).

Refusals: MLPH0 through Lira, MLPH1 history, MLPH2 no longer with the company, MLPH3 notice not read, MLPH4 10 a
day, MLPH5 reason missing or not plain words, MLPH6 the file didn't arrive, MLPH7 no
picture to remove, MLPH8 not a JPEG, PNG or WebP, MLPH9 a notice reading is kept.

## Claude defaults for the owner to confirm (22 Dec 2026)

1. A picture is optional and only the person themselves adds it.
2. 256 pixels square, at most 100 KB stored, 10 uploads a person a day.
3. **The notice is a draft (version 0.1), "confirm with the lawyer".** It is a notice, never consent, and nothing
   depends on it. When the lawyer's wording comes, a new version is added by a migration and people read it once
   before their next picture.
4. A leaver's picture stops showing at once and is deleted 30 days later; it comes back if they return sooner.
5. Someone whose picture was removed sees the reason and may add another. There is no block on adding again.
6. HR removes pictures from the employee page. HR can't open Settings > Team, so for a manager with no employee
   record an owner, super admin or admin removes it.
7. A person who works for two customer companies has a separate picture in each.
8. While a company is read-only or suspended nobody can add a picture; removing still works.
9. A custom role sees employees' pictures only when it shows a part of the app with people in it.

**With ID cards (slice ID.1, docs/ID_CARDS.md):** a card uses a copy of the picture after its own notice; removing the
picture stops that card. The picture's notice is version 0.2, a draft.
