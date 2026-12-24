# Operations runbook

## Backup and restore drill (slice 9.1)

The drill proves that Metalira's production data can be brought back: production is copied into a
separate, empty Supabase project, the copy is checked (row counts, migrations, security policies,
Storage files and a tenancy isolation check), and the time each step takes is written down.

The Supabase organisation is on the Free plan, which has no downloadable or restorable daily
backups. So the drill uses the free method the owner chose (11 Dec 2026): a read-only logical dump
of production taken on the owner's Windows PC, restored into a second, free Supabase project. On
Supabase Pro it gets simpler: see [On Supabase Pro](#on-supabase-pro).

Production is only ever read. The scripts refuse to restore into production, and refuse to restore
into a database that already holds the app.

### Owner's steps

Do these in one PowerShell window, from the repo folder. Times are rough, for today's pilot-sized
data; record the real ones (the scripts do it for you).

| # | Step | Command or place | About |
|---|---|---|---|
| 1 | Save the PII key you found in your password manager (step 7 checks it is production's key) | Your password manager ([The encryption key](#the-encryption-key)) | before the drill |
| 2 | Install the tools, once | PostgreSQL 17 command-line tools, Node 24, the repo with `pnpm install` ([Before you start](#before-you-start)) | 20 min, once |
| 3 | Create the restore project, once | Supabase dashboard ([Create the restore project](#create-the-restore-project)) | 5 min, once |
| 4 | Set the variables for this window | `.\scripts\restore-drill\0-set-variables.ps1` | 5 min |
| 5 | Dump production (read-only) | `.\scripts\restore-drill\1-dump.ps1` | 2 to 10 min |
| 6 | Restore into the restore project | `.\scripts\restore-drill\2-restore.ps1` | 3 to 15 min |
| 7 | Check your saved encryption key against the copy | `.\scripts\restore-drill\5-verify-key.ps1` | 2 min |
| 8 | Copy the Storage files | `.\scripts\restore-drill\3-storage-copy.ps1` | 5 to 20 min |
| 9 | Check the copy, paste the report to Claude | `.\scripts\restore-drill\4-check.ps1` | 2 min |
| 10 | Clean up | Pause or delete the restore project; delete or lock away the dump ([Clean up](#clean-up)) | 5 min |

The whole drill, after the one-off set-up, is about 30 to 60 minutes.

Never paste a password, connection string with its password, or secret key into chat, an email, a
file in the repo or a PowerShell command line. Step 4 asks for them with hidden input instead.

### The encryption key

NIN, BVN, bank account numbers and RSA PINs are encrypted by the app before they reach the
database (`PII_ENCRYPTION_KEY`, AES-256-GCM, `src/server/crypto/pii.ts`). The dump and the copy keep
them as ciphertext. They can be read again **only with the same key**. The key also peppers worker
PIN hashes (`src/server/identity/pin.ts`), so worker PIN sign-in on a restored project needs it too.

- The key lives in Vercel's environment variables. Once Vercel marks a variable **Sensitive**, it
  can't be revealed again, by you or anyone. So the only time to save a copy is when the key is
  created: put it in your password manager at that moment.
- Keep that copy separate from the dump and from Supabase. Without it, a restore is unreadable for
  those columns, and they can't be recovered.
- The owner found a candidate key (11 Dec 2026). The drill's step 7 proves whether it is production's
  key. Only if it says "no" is a key change (slice 9.0b) needed; then run the drill again after it.
- Step 7 checks the saved key against the copy ([Step 7](#step-7-check-the-saved-key)). The other
  steps never need the key.

### Before you start

1. **PostgreSQL 17 command-line tools.** The drill needs `pg_dump`, `pg_dumpall` and `psql`,
   version 17 or newer (production runs Postgres 17).
   - Download the Windows installer from EDB: on https://www.postgresql.org/download/windows/ choose
     "Download the installer", then version 17 for Windows x86-64.
   - In the installer's "Select Components" page, tick **Command Line Tools** only (untick
     PostgreSQL Server, pgAdmin and Stack Builder). Nothing runs in the background.
   - Add the tools to your PATH: Start menu, "Edit the system environment variables", Environment
     Variables, select `Path` under your user variables, Edit, New, and add
     `C:\Program Files\PostgreSQL\17\bin`. Close and reopen PowerShell.
   - Check: `pg_dump --version` and `psql --version` both print 17.x.
2. **Node 24 and the repo.** Install Node 24 from https://nodejs.org (the LTS installer is fine)
   and pnpm (`npm install -g pnpm`). In the repo folder run `pnpm install` once. The scripts use
   the repo's own packages.
3. **PowerShell may block scripts.** If `.\scripts\restore-drill\1-dump.ps1` says running scripts
   is disabled, run this once in the same window, then try again:
   `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`. It lasts only for that window.

### Create the restore project

1. In the Supabase dashboard, **New project** in the same organisation. Name it
   `metalira-restore-drill`. Any EU region is fine (the restore project is in eu-central-1,
   Frankfurt, while production is in eu-west-1, Ireland). The Free plan allows two active free
   projects, so production and this one fit.
2. Set a database password made of letters and digits only, and save it in your password manager.
3. Leave it empty: no tables, no extensions to turn on, no SMTP. The restore adds what it needs.
4. Turn off sign-ups on it: Authentication > Sign In / Providers > untick **Allow new users to sign
   up**. Do not add SMTP settings: without them Supabase's built-in email only reaches members of
   your Supabase team, so the copy can't email real users.
5. Never put the restore project's URL or keys into Vercel or any `.env` file. The app must never
   point at the copy.

Its Postgres may be a newer patch release than production's (for example 17.12 on the restore
project and 17.11 on production). That is fine: `pg_dump` 17 and `psql` 17 work with both.

### Where to find each value

For **each** project (production and the restore project):

- **Session pooler connection string (IPv4):** open the project, click **Connect** at the top of
  the dashboard, choose the **Connection string** tab, set **Method** to **Session pooler**, and copy
  the URI. It looks like
  `postgresql://postgres.<project-ref>:[YOUR-DATABASE-PASSWORD]@aws-1-<region>.pooler.supabase.com:5432/postgres`.
  Copy it as it is, with its placeholder (`[YOUR-PASSWORD]` or `[YOUR-DATABASE-PASSWORD]`). If the
  dashboard filled in your real password, the setup script drops it and never keeps it, but don't
  paste that string anywhere else (and reset the password if you did). Use the Session pooler, not
  the Direct connection (`db.<project-ref>.supabase.co`): the Direct one needs IPv6, which most home
  connections in Nigeria don't have, and the setup script refuses it.
- **Database password:** from your password manager. If you don't have production's, reset it in
  Project Settings > Database > Reset database password. The app connects with API keys, not with
  this password, but anything else you set up with the old password (a database tool on your PC,
  for example) will need the new one. A reset can take a few minutes to work.
- **Project URL:** Project Settings > Data API > Project URL (`https://<project-ref>.supabase.co`).
- **Secret key:** Project Settings > API Keys > Secret keys. For production, create a new secret key
  just for the drill (name it `restore-drill`) and delete it after the drill, so the app's own key is
  never handled. Do the same on the restore project.
- **Supabase's certificate:** Project Settings > Database > SSL Configuration > **Download
  certificate** (a file such as `prod-ca-2021.crt`, saved to your Downloads folder). Download it
  from both projects. It is public, not a secret. Every database connection the drill makes checks
  the server's certificate against it and the host name (`verify-full`), so nobody in between can
  pretend to be Supabase. Without it the scripts stop; they never fall back to an unchecked
  connection.

The project ref is not a secret, but keep it out of the repo all the same.

### Set the variables

Run:

```powershell
.\scripts\restore-drill\0-set-variables.ps1
```

It asks, in turn, for production's Session pooler string (as copied) and password, the
restore project's string and password, the two certificate files, then each project's URL and
secret key, and the drill folder. Passwords and keys are typed hidden and never saved in
PowerShell's history. The connection strings are kept **without** the password; each database
command gets the password for that one command only (in `PGPASSWORD`, removed straight after), so
it never shows in a process list. Press Enter to skip a question. At the end it lists which
variables are set, never their values.

The variables last only for this PowerShell window: `PROD_DB_URL`, `PROD_DB_PASSWORD`,
`RESTORE_DB_URL`, `RESTORE_DB_PASSWORD`, `DRILL_CA_FILE`, `PROD_API_URL`, `PROD_SECRET_KEY`,
`RESTORE_API_URL`, `RESTORE_SECRET_KEY` and, optionally, `DRILL_DIR`. Close the window when the
drill is done.

### Where the dump is kept

The dump goes in a private folder **outside the repo**: `DRILL_DIR`, or by default
`C:\Users\<you>\metalira-drill`. The scripts refuse a folder inside the repo or inside OneDrive
(which copies it to the cloud). If Windows has moved your user folder into OneDrive, set
`DRILL_DIR` to a local folder such as `C:\metalira-drill`.

It holds personal data: names, emails, phone numbers, work records, payroll and invoices, and the
sign-in secrets of every login: **password hashes** and **MFA secrets** (authenticator app seeds and
recovery codes, where set). NIN, BVN, bank account numbers and RSA PINs stay encrypted (ciphertext)
in it. Never put it in the repo, OneDrive or Google Drive, an email or a chat. Delete it after the drill, or keep it only on an
encrypted drive (BitLocker) if you want a dated offline copy.

What the folder holds after the drill:

| File | What it is |
|---|---|
| `roles.sql` | Database roles, without passwords (Supabase's own roles left out) |
| `schema.sql` | The app's schemas (`public`, `private`): tables, functions, policies, triggers, grants |
| `auth-storage-extras.sql` | The app's own triggers on `auth.users` and policies on `storage.objects` |
| `history.sql` | The migration history (`supabase_migrations`) |
| `data.sql` | All the rows: app tables, auth users (with password hashes) and identities, MFA factors (with their secrets), Storage buckets and file metadata |
| `cron-restore.sql`, `cron-jobs.txt` | The pg_cron jobs (names, schedules, the SQL they run) |
| `counts-before.txt`, `counts-after.txt`, `counts-copy.txt` | Counts only, for the check |
| `manifest.txt` | When the dump was taken, the pg_dump version, file sizes and SHA-256 |
| `drill-timings.csv` | How long each step took |
| `restore-output.txt`, `side-effects-off.txt`, `isolation-probe.txt`, `check-report.txt` | Restore output, what the restore turned off, and the check report |

### Step 5: dump production (read-only)

```powershell
.\scripts\restore-drill\1-dump.ps1
```

It follows Supabase's "Backup and restore using the CLI" guide, with PostgreSQL 17's own `pg_dump`
instead of `supabase db dump`, so Docker isn't needed. It applies the same filters as the CLI (the
same Supabase schemas and roles left out, the same edits), counts production just before and just
after the dump, and writes the files above.

It is read-only: `pg_dump` and `pg_dumpall` only read, inside a read-only transaction, and the
small SQL files it runs start with `begin read only` and end with `rollback`. It first checks that
`PROD_DB_URL` is not a restore-drill copy (a copy carries the drill's marker, see step 6).

Warnings such as "there are circular foreign-key constraints" are normal: the restore loads the
data with triggers off, as Supabase's guide does.

What is left out on purpose (Claude defaults, see docs/PHASE_9.md "What 9.1 built"):

- Signed-in sessions, refresh tokens, sign-in links, MFA challenges and Supabase's sign-in log:
  no production token or link reaches the copy. On a restored project people sign in again.
- Queued outbound HTTP calls (`net`) and database-webhook history (`supabase_functions`): the app
  uses neither, and a copy must never replay them.
- pg_cron run history. The jobs themselves are kept (see step 6).
- Realtime settings, Auth settings (providers, email templates, redirect URLs), API keys and Edge
  Functions are not in the database; the app has no Edge Functions or Realtime publications.

### Step 6: restore into the restore project

```powershell
.\scripts\restore-drill\2-restore.ps1
```

Before it writes anything it checks three things, and stops if any fails:

1. `RESTORE_DB_URL` names a project, none of its project refs (in the user name or the host) is
   production's, and its host is not production's host. (The only accepted shared host is
   Supabase's Session pooler host of one region, and only when the two strings name two
   different project refs.)
2. The restore project is empty: it doesn't already hold the app's tables. Production always does.
3. You type the restore project's ref, shown on screen.

Then it runs the whole restore in **one transaction**: roles, schema, the auth and Storage extras,
the migration history, then the data with triggers off (`session_replication_role = replica`, as
Supabase's guide does; the app's ENABLE ALWAYS and ENABLE REPLICA triggers are paused for the load
and turned back on, in their own mode, before the end), then the **marker**, the cron jobs and the
safety switches below. If anything fails, all of it is rolled back and the restore project stays
empty, so you can simply fix the problem and run it again.

The marker labels the copy as a restore-drill copy in two places: a `restore_drill` schema with one
row, and a private Storage bucket `restore-drill-marker`. Production never has either. Steps 7, 8
and 9 refuse to run unless the copy carries it, step 8 also refuses if production's Storage shows
it (swapped variables), and step 5 refuses a "production" that carries it. The marker is left out
of the counts.

#### What the restore turns off

The copy must never email anyone, call a production URL or touch a real user. In the same
transaction, before anything is committed:

- **Every pg_cron job is off.** Production's 7 jobs (expire imports, apply held bank-detail
  changes, apply held company bank accounts, purge bank lookups, end due contracts, purge Lira
  usage, purge Lira cards) are scheduled again on the copy with the same name, schedule and SQL,
  and turned off in the same statement (`cron.alter_job(..., active := false)`). Then a safety net
  turns off any job still active. None ever runs on the copy. After the commit the script checks
  that no job is active and stops loudly if one is.
- **Every trigger that sends HTTP is disabled**: pg_net's `net.http_*`, a database webhook, or any
  function that calls one of those, directly or through other functions (followed through up to 5
  levels of calls). The app has none; this covers one ever added from the dashboard. App functions
  that reach outbound HTTP are named in the list (none today).
- **Emailed links from production stop working**: the one-time tokens on `auth.users` (email
  confirmation, password recovery, email change, reauthentication, phone change) are blanked.
  Sessions, refresh tokens and sign-in link rows were never dumped.

Step 6 then prints, by name, everything it turned off (also saved as `side-effects-off.txt`).

Things that already can't reach real people:

- The app's emails (invoices, payslips, reminders, digests) are sent from Vercel through Resend,
  and the Vercel crons call production only. The copy has no app pointed at it.
- The copy's own Auth can't email outsiders while it has no SMTP settings and sign-ups are off
  ([Create the restore project](#create-the-restore-project)).

### Step 7: check the saved key

```powershell
.\scripts\restore-drill\5-verify-key.ps1
```

It asks for the key from your password manager (44 characters, ending with `=`), hidden as you
type. It reads one encrypted value (a bank account number, NIN or RSA PIN) from the **copy**,
read-only, and tries to decrypt it with the app's own decryption code. It prints only one line:

- **`Key works: yes`**: the key you saved is the key production uses. A restore is readable with it.
- **`Key works: no (wrong key)`**: the saved key is not production's key. Tell Claude. The planned
  key change (slice 9.0b) puts a new key in place, saved in your password manager at that moment;
  run the drill again after it.
- `no (unknown version)`, `no (no encrypted values found)` or `no (not a valid key ...)`: tell
  Claude the line as it is.

The key is kept in memory only and handed to Node on standard input: never shown, saved, logged or
put on a command line. The value and its decrypted text are never printed. The script refuses to
run when `RESTORE_DB_URL` names production's database or has no restore-drill marker, so it only
ever reads the copy. It connects with TLS checked against Supabase's certificate.

### Step 8: copy the Storage files

```powershell
.\scripts\restore-drill\3-storage-copy.ps1
```

The restore already brought the buckets and each file's metadata; this copies the files themselves
through the Storage API (Supabase's "Migrating storage objects" method), bucket by bucket, to the
same paths. Before anything it checks that each project URL belongs to its own database string
(`PROD_API_URL` to `PROD_DB_URL`'s project, `RESTORE_API_URL` to `RESTORE_DB_URL`'s), that the two
are different projects, and that the destination's Storage shows the `restore-drill-marker` bucket
while production's doesn't: swapped variables are refused. Production is only read (list and
download). Uploads use upsert, so running it again
is safe. It prints counts per bucket (files on production, copied, failed), then counts both sides
again and compares up to 3 files a bucket byte for byte (SHA-256). File paths are never printed;
any that failed are listed in `storage-copy-failures.txt` in the drill folder.

### Step 9: check the copy

```powershell
.\scripts\restore-drill\4-check.ps1
```

It prints a report, counts only, to paste back to Claude (also saved as `check-report.txt`):

- **Counts side by side:** production just before and just after the dump, and the copy, for the
  rows in every table of `public` and `private`, auth users and identities, the number of
  migrations and the latest one, tables with row-level security on, policies, functions, triggers,
  Storage buckets and files per bucket, and cron jobs. Each line says `same`, `within` (production
  changed during the dump and the copy lies in between), `expected` (cron jobs active: 0 on the
  copy by design), or `DIFFERENT` / `MISSING`.
- **Tenancy isolation on the copy:** for up to 5 restored members, each in a different company, it
  signs in as that member inside a transaction (rolled back at the end) and counts, in every public
  table with `organisation_id`, the rows of other companies they can see. All must be 0, while they
  do see their own company's rows. Then it checks that the signed-out role sees no row at all. The
  repo's own isolation suite (`tests/rls/isolation.test.ts`) refuses hosted projects by design; it
  runs in CI on every pull request against the same migrations.
- **Storage files through the API** on both sides, when the Storage variables are set.
- **Timings** of each step.

Before anything it runs the production guard (so `PROD_DB_URL` must be set) and checks the copy's
restore-drill marker: the isolation probe writes inside a transaction it rolls back, so it only
ever runs on the marked copy. It doesn't connect to production's database (production's counts
come from step 5). The report names the copy only as "restore project" and its region, never the
project ref.

### Recording timings

Each script appends to `drill-timings.csv` in the drill folder (`step, started_utc, finished_utc,
seconds`) and prints the time taken. The check report includes the file. For the write-up, the
numbers that matter are: the data dump, the restore, the Storage copy, and the total from starting
step 5 to a passing check.

### Clean up

1. **Restore project:** pause it (Project Settings > General > Pause project) if you'll run the
   drill again soon, or delete it (Project Settings > General > Delete project). It holds a full
   copy of production's personal data, so don't leave it running.
2. **Secret keys:** delete the `restore-drill` secret keys you made on both projects.
3. **The dump:** delete the drill folder (`Remove-Item -Recurse -Force "$HOME\metalira-drill"`) and
   empty the Recycle Bin, or move it to an encrypted drive if you want to keep a dated copy.
4. **PowerShell:** close the window, so the variables are gone.

### Run it again

Each drill restores into an **empty** project. To repeat it, delete the restore project and create
a fresh one ([Create the restore project](#create-the-restore-project)), then run steps 4 to 10.
Step 5 overwrites the dump files in the drill folder; `drill-timings.csv` keeps every run.

### If something goes wrong

- **"pg_dump was not found" or "version 16":** the PostgreSQL 17 `bin` folder is not first on PATH.
  Reopen PowerShell after changing PATH.
- **Wrong password or "SCRAM" errors:** check the password; a reset can take a few minutes. Run
  step 4 again.
- **A step stopped with an error:** a restore keeps nothing (one transaction). Send Claude only the
  line that starts with `ERROR:` and the step number, nothing else from the screen: the scripts
  print errors in short form, without the rows around them.
- **"certificate verify failed" or "CA certificate was not found":** download the certificate again
  ([Where to find each value](#where-to-find-each-value)) and run step 4 again.
- **"The restore database already holds the app":** the restore project isn't empty. Delete it and
  create a fresh one.
- **Some Storage files failed:** run step 8 again. If it repeats, send Claude the counts, not the
  failures file.

### On Supabase Pro

When the organisation moves to Supabase Pro (planned at launch to live customers, owner decision 7):

- Supabase takes **daily backups** automatically and keeps 7 days of them (more with point-in-time
  recovery, a paid add-on). They are physical backups taken by Supabase, so step 5 is no longer
  needed for the drill.
- **Restore to a new project:** in the production project, Database > Backups, pick a daily backup
  (or a point in time) and choose "Restore to a new project". Supabase builds the new project from
  the backup, including the database and Storage file metadata, without touching production.
- The drill then becomes, in this order (record the time from the restore's start):
  1. Restore to a new project from the dashboard.
  2. **Before anything else**, in the new project: Authentication > Emails > SMTP Settings shows no
     custom SMTP (turn it off if the restore brought one), and Authentication > Sign In / Providers
     has "Allow new users to sign up" off.
  3. **At once**, in the new project's SQL editor, paste and run the contents of
     `scripts\restore-drill\sql\marker.sql` followed by `scripts\restore-drill\sql\disable-side-effects.sql`
     (one run). A physical backup brings production's pg_cron jobs **active**; this turns every
     one off, disables any HTTP trigger, blanks the emailed-link tokens and adds the
     restore-drill marker that steps 7 to 9 require. Then check
     `select count(*) from cron.job where active;` is 0.
  4. Steps 4 (variables for the new project), 7, 8 if the restored project lacks the Storage files,
     and 9. Steps 5 and 6 aren't used, so take production's counts (read-only) for `4-check.ps1`
     yourself, as close as possible to the backup's time, with the password kept off the command
     line:

  ```powershell
  $env:PGPASSWORD = $env:PROD_DB_PASSWORD
  try {
    psql -X -q -A -t -v ON_ERROR_STOP=1 "--dbname=$env:PROD_DB_URL" -f scripts\restore-drill\counts.sql -o "$HOME\metalira-drill\counts-before.txt"
  } finally {
    Remove-Item Env:PGPASSWORD
  }
  Copy-Item "$HOME\metalira-drill\counts-before.txt" "$HOME\metalira-drill\counts-after.txt"
  ```

  Rows written to production after the backup show as `DIFFERENT`; judge those by date.
- Check Supabase's current backup documentation when moving to Pro; what a restore includes can
  change.
- The encryption key rule is the same: a restore is readable only with the key saved in your
  password manager.

## Subscription payments to review, credit notes and refunds (slice 9.4)

Metalira-side only: this is Metalira's own subscription money, never a customer company's. Run in the Supabase SQL
editor of the production project (the database owner). Nothing here is on a screen, and Lira never does it.

**1. Money that gave no value (review M1).** A payment the provider confirmed but the app didn't apply: a second
payment of an invoice already paid (`already_paid`), a part or overpayment (`needs_review`), or a wrong amount,
currency or environment (`mismatch`). Check weekly, and after any customer says they paid twice:

```sql
select u.recorded_at, u.outcome, u.invoice_number, u.amount_kobo / 100.0 as naira, u.currency,
       u.provider_env, u.transaction_reference, o.name as company
from private.subscription_payments_to_review u
left join public.organisations o on o.id = u.buyer_organisation_id
order by u.recorded_at desc
limit 100;
```

The view leaves out any reference that later gave value: a payment first seen for review (`needs_review`) or with a
wrong amount can settle as paid on a later delivery or the daily reconcile, and then it is no longer money to refund.
Run the query again just before refunding, and check the transaction's status in the Monnify dashboard too. Every row
ever recorded stays in `private.subscription_unapplied_payments`. The amounts are kobo; the `naira` column is for
reading only. For each row: find the transaction in the Monnify
dashboard by its transaction reference and confirm the money arrived. Then either:
- **refund it** from the Monnify dashboard (or by bank transfer to the payer), and keep the refund's reference with
  the row in Metalira's own records; or
- for a part payment, refund it too and ask the customer to pay the invoice again in full: the app gives value only
  for an exact payment, and there is no way to apply money by hand.

**2. Cancelling an invoice (review M3).** A void (an invoice issued in error, a Lira pack the owner didn't want) or the
record of a refund of a paid invoice. One credit note cancels one whole invoice, VAT reversed with it, numbered
`MLC-000001`; it is never edited and an invoice gets at most one:

```sql
select number, total_kobo, refund_due
from private.issue_subscription_credit_note(
  '<invoice id>',              -- public.subscription_invoices.id
  'Lira pack bought by mistake', -- the reason: the company's owners, super admins and Finance read it
  'Metalira support (your name)' -- who issued it, also read by them
);
```

Both texts refuse account numbers and other personal numbers. `refund_due = true` means the invoice had been paid: refund the money as in step 1, outside the app. The company's
status is worked out again at once; the invoice shows "Cancelled" on Settings > Subscription and its PDF says so.

**3. Not handled by the app (review L8, a follow-up):** refunds made in the provider's dashboard and card chargebacks
send no event the app reads, so they change nothing here. After a refund or chargeback of a paid invoice, issue a
credit note for it (step 2), so the books and the company's status agree.

**4. The discount (Q5).** `select private.set_subscription_discount('<company id>', 3000, 'Founding customer');`
applies 30% from the next subscription invoice; `0` removes it.

## The address on ID cards

Every ID card's code opens `<address>/id/<code>`. The address is one server setting, `ID_CARD_CHECK_URL` (https, no
path); unset, it is the app's own address. A printed card carries it for up to a year.

- **If the app moves to another web address, the old one must keep forwarding `/id/...` to the new one** (same path, a
  temporary redirect) until the last card printed with it has run out: a year after the move. Otherwise every printed
  card stops checking.
- Changing the setting changes only cards shown or printed afterwards. Codes themselves stay the same.
- Never point it at an address Metalira doesn't own.
- If the server's saved-details key changes, cards already in hand keep checking, but their codes can't be drawn again:
  the app shows "Replace it to print one".
- Scans of a working card have no limit, so a client's gate never gets refused. If somebody floods the page, a high
  limit for each address on `/id/*` in Vercel's firewall is an option. Check what it costs first and get the owner's
  yes: it may be a paid feature.
- The picture clean-up runs with the daily contract-documents job (`idCardPhotosDeleted` in its answer).

## Chat files: how full, and raising the limits (slice 14.4a)

Admin portal, System, "Chat files" shows what team chat keeps and what the whole app keeps. Today every customer shares 1 GB (Supabase's
free plan): chat keeps at most 300 MB, one company 100 MB (25 MB in its trial), and chat takes nothing more once all files together pass 750 MB. Then people read
"Files can't be sent just now" and messages still work.

From 80% of either, the overview and the System page show an alert.

One line in the SQL editor changes them all, in MB: all chat files, one company's, where chat stops for the sake of everything else, and one company's in its trial. The
day Supabase Pro is on (100 GB included when this was written; check its page), for example:

```sql
select private.set_chat_file_limits(40000, 2000, 80000, 200);
```

Two more numbers can follow: what every company in its trial keeps together (100 MB now) and what the reports of one company keep
(100 MB now). Left out, they stay as they are.

Keep the third under what the plan includes. It works at once, with no deploy.

An hourly job (`/api/cron/chat-files`, "Chat files clean-up" on the System page) lets go of files nobody sent for 3 hours and deletes those of
messages removed 7 days ago. If it stops, unfinished files pile up and new ones are refused; messages still work.

## Team chat: what to watch on the free plan (slice 14.7)

Read in Supabase's documentation on 23 Dec 2026; read it again before relying on a number.

| What | Free | Pro | What uses it | What happens at the limit |
|---|---|---|---|---|
| Database size | 500 MB, then read-only: **the whole app stops saving** | see the page | Everything. Live signals stay 3 days (`realtime.messages`) | Raise the plan before it is near |
| Realtime messages a month | 2 million | 5 million | One for each signal, and one for each open screen that receives it | Chat reads every 15 seconds instead |
| People online at once | 200 | 500 | One connection for each open screen with Chat | The next person's chat reads every 15 seconds, and tries again |
| Transfer a month | 5 GB, and 5 GB cached | see the page | Files opened (300 MB a login a day at most), pages, exports | See Supabase, Usage |

Look at Supabase, Organization, Usage once a week while on the free plan. How many live signals went today, and from how many logins (nothing says to whom):

```sql
select count(distinct user_id) as logins, sum(sent) as signals, max(sent) as most_by_one
from private.chat_signal_days where day = (now() at time zone 'UTC')::date;
```

The admin portal, System, "Chat files" shows the same, with a warning at 80% there and on the overview.

Most a day now: 10,000 for one login, 15,000 for one company, 30,000 for everyone together (12 MB a day). Past that chat still works, and
open screens read every 2 minutes. On Pro, one line raises them:

```sql
select private.set_chat_signal_limits(10000, 40000, 75000, 8000);
```

The last number is the plan's database size in MB, for the warning only (500 now; left out, it stays). "Database" on the same page shows the real size of
everything the app keeps but files; from 80% it warns there and on the overview.

### How many people one database carries (an estimate)

**An estimate, not measured on Supabase.** From the load test of 23 Dec 2026 on a local machine (docs/PHASE_14.md "14.7 load test"), whose processors are
stronger than a small Supabase server's.

- A message to a big group costs about 6 ms of database processor for each open screen. If chat may use half of one core, that is about 80 screens a second:
  a message to 300 open screens every 4 seconds, or to 1,000 every 12.
- The number of people online at once ends first: 200 on Free, 500 on Pro (Supabase's documentation, 23 Dec 2026; more can be paid for). So Free suits a pilot, and one Pro database
  plausibly carries about 500 people with chat open.
- Before promising a company 1,000 people online, run the test on a server of the size it would get, never on production.

Signals go only to people whose app is open, so the caps above last longer the fewer that is.

## Two-step sign-in (slice 2.6a)

After the password, Google or an emailed link, a manager who switched it on types a 6-digit code from an app on their phone. The check is in
`private.session_trusted()`, which every access rule reads, so a mistake there could stop everybody. The ways out, smallest first.

**The first days in live.** Nobody has it on after the release, and nobody tried it on a real phone before. So, in this order:

1. One spare login (an ops manager in the pilot company, never the owner's own): turn it on in Settings > Your account on a real phone, sign out, sign in
   with a code. This is also the first check that our emails with the 8-digit code arrive.
2. Then the owner's own login, with a spare phone app added within the hour.
3. Only then require it for others on Settings > Team.

If step 1 goes wrong, clear that one login (1 below). Nobody else is affected.

**1. One person can't get in, and nobody can help them.** First the ordinary ways: their spare; an owner on Settings > Team; Metalira support's
reset in the admin portal (the only owner, or somebody who manages two companies; 3 days). When those 3 days start, the person and the company's
owners are emailed. Super admins aren't, though one could have done the reset: tell them yourself if it matters. When none works, in the live project's SQL editor:

```sql
select private.two_step_clear_login('their@address');
```

It takes two-step sign-in off that login, signs it out everywhere, removes its phone apps (not a Metalira admin's) and writes the reset down. They
then sign in with their password. It also takes off a phone app somebody else added, when two-step was never switched on. No API role can call it. Before you run it, check that it is really them: call a number you already
have, and ask an owner of the company if there is one. It is also the way out when **somebody else switched it on**: a password alone can't do
that (the email code stops it), but someone who also reads their email could. Then:

1. run the line above;
2. in Authentication > Users, send them a password reset, so the known password stops working;
3. have them turn it on again themselves, with their own phone.

**2. The only owner of the pilot company, who is also a Metalira admin.** Support is refused for a Metalira admin's login (MLPX6), and an owner is
refused their own (MLTW8). The same phone app opens both doors, so losing it closes both.

- *Before it happens:* add a spare phone app in Settings > Your account the day two-step is turned on. It answers in the admin portal too.
- *If it happens:* run `private.two_step_clear_login` with the owner's address. Sign in to the manager app with the password. The admin portal
  still asks for the lost phone app's code: a second owner admin removes them (Admins), then adds them again; removing them takes the old phone
  app off. With no second admin, in the SQL editor:

```sql
-- The phone apps of that one login, once two_step_clear_login has run.
delete from auth.mfa_factors where user_id = (select id from auth.users where lower(email) = 'their@address');
```

  The portal then asks them to set up a new one at the next sign-in.

**3. Our emails don't arrive, and somebody is past their date.** They can't switch it on without the 8-digit code we email, so they can't get in at all.
First look whether emails go out: Resend's dashboard, and the junk folder. While they don't, in this order:

- **Relax the rule for a day.** An owner who can still get in chooses **Nobody has to** on Settings > Team (it asks for their phone's code). Everybody is back in at once with their
  password. When emails work again, the owner chooses the rule again, and everybody gets a fresh 14 days.
- No owner can get in either: lift that company's rule in the SQL editor. It is kept in the history like any other choice.

```sql
insert into public.two_step_rules (organisation_id, who, created_by)
select r.organisation_id, 'nobody', r.created_by from public.two_step_rules r
where r.organisation_id = 'the company''s id' order by r.seq desc limit 1;
```

- Many companies at once: take the check out (below), and put it back when emails work.

Somebody who already has two-step on is not stopped by this: signing in needs their phone, not an email.

**4. Nobody can get in: take the check out.** Paste all of `supabase/take-out/two-step-sign-in.sql` into the SQL editor and run it. `session_trusted()`
is again word for word what it was before 2.6a, so a revoked session, a banned company and the Google rules still hold, and the app stops
asking for codes at once, somebody half way through the code page included. Nothing is deleted. The admin portal keeps its own code.
If the file stops with "The check did not come out", nothing was changed.

**Putting it back.** Fix what was wrong with a new migration first. Then paste all of `supabase/take-out/two-step-sign-in-back.sql`. People who have it on are
asked for a code at their next page. In companies that require it, everybody gets a fresh 14 days: without that, whoever's 14 days ran out while
the check was out would be stopped that minute. Run it at a quiet time and tell the owners a day before. `tests/rls/two-step-take-out.test.ts` runs both files.

**A phone app on a login that never switched two-step on.** Phone-app codes have been on in the live project since the admin portal (AP.1), so anybody who
knows a manager's password can add a phone app to that login through Supabase, before and after 2.6a. It opens nothing for them, but Supabase then
refuses the person a new password (a reset link ends in "couldn't set the password"). With 2.6a the person removes it themselves ("This isn't
my phone", after a code to their email), or an owner does on Settings > Team. Before 2.6a is live, or if neither works, in the SQL editor:

```sql
-- Look first: a Metalira admin's phone app must stay.
select f.id, f.friendly_name, f.created_at, exists (
  select 1 from private.platform_admins a where a.user_id = u.id and a.removed_at is null) as metalira_admin
from auth.users u join auth.mfa_factors f on f.user_id = u.id where lower(u.email) = 'their@address';
-- Then, when metalira_admin is false:
delete from auth.mfa_factors where user_id = (select id from auth.users where lower(email) = 'their@address');
```

Then have them choose a new password from an emailed link: somebody knows the old one.

**Deleting a login.** Supabase's ordinary delete works for a login with two-step on. Its "soft delete" (keep the row, blank it) answers with an error; the app
never uses it.

**Accepted risks.** Codes tried straight against Supabase, past our pages, are held only by Supabase's own limits until the Team plan's hook is on
(as AP.1). A code works more than once inside its 30 seconds or so: that is Supabase's window. Somebody who knows a password can keep
the code step locked by typing 5 wrong codes every 15 minutes; the email tells the person to change their password.

## Follow-up: row-level security on older private tables

Found 23 Dec 2026 (docs/ROLES.md "Roles that hide Leave" put Phase 14's four right). These tables in the `private` schema hold a company's
records and have row-level security off. **Nothing is open:** no signed-in person, visitor or API key has a grant on any of them, only the
database's own functions read them. The project's rule is row-level security on every such table, so a later migration switches it on
(`alter table private.<name> enable row level security;`, no policy needed), after checking that every function using them is a definer
owned by the tables' owner:

`attendance_moves`, `company_deletions`, `company_departures`, `leave_no_shift_starts`, `office_mapping_deletes`, `password_lock_emails`,
`platform_admin_actions`, `platform_admin_requests`, `platform_company_holds`, `platform_company_labels`, `platform_company_notes`,
`platform_company_provisions`, `platform_feature_kills`, `platform_owner_invite_issues`, `platform_support_invite_links`,
`subscription_webhook_events`, `team_invite_sends`.

## Carried deductions: was one taken twice? (slice PS.1)

Before PS.1 a run could miss somebody's newest payslip (docs/PHASE_5.md "Pay run speed (PS.1)"), once people × posted runs passed 1,000 in one group of up to 200 people:
200 people at 6 runs, 143 at 7, 100 at 11, 50 at 21. A balance already settled could then be taken again, or one still owed left out. This query lists the payslips to look at.
It only reads. **Claude never runs it on the live database without the owner's own word.** Its answer holds staff IDs and amounts: don't paste it anywhere public.

<!-- carried-check -->

```sql
with slips as (
  select o.name as company, w.staff_id, r.period_start, r.pay_date, s.carried_forward_kobo as carried_on,
    lag(s.carried_forward_kobo, 1, 0::bigint) over (
      partition by s.organisation_id, s.worker_id order by r.period_start, r.created_at
    ) as owed,
    -- What the run started from: the balance it brought in, and any part it wrote off first.
    coalesce((
      select sum((t -> 'inputs' ->> 'wanted_kobo')::bigint) from jsonb_array_elements(x.steps) t
      where t ->> 'step' = 'carried_deduction' and t -> 'inputs' ->> 'wanted_kobo' ~ '^[0-9]{1,16}$'
    ), 0) + coalesce((
      select sum((t ->> 'value_kobo')::bigint) from jsonb_array_elements(x.steps) t
      where t ->> 'step' = 'carry_window_passed' and t ->> 'value_kobo' ~ '^[0-9]{1,16}$'
    ), 0) as brought,
    coalesce((
      select sum(l.amount_kobo) from public.payslip_lines l where l.payslip_id = s.id and l.code = 'carried_deduction'
    ), 0) as taken
  from public.payslips s
  cross join lateral (
    select case when jsonb_typeof(s.trace -> 'steps') = 'array' then s.trace -> 'steps' else '[]' end as steps
  ) x
  join public.payroll_runs r on r.id = s.run_id
  join public.workers w on w.id = s.worker_id
  join public.organisations o on o.id = s.organisation_id
  where r.status in ('approved', 'released')
    and (r.kind = 'regular' or (r.kind = 'off_cycle' and r.off_cycle_reason in ('final_pay', 'missed_worker')))
)
select company, staff_id, period_start, pay_date, owed, brought, taken, carried_on,
  case when brought > owed then 'brought in more than was owed' else 'part of what was owed is missing' end as finding
from slips
where brought <> owed
order by company, staff_id, period_start;
```

No rows means nothing to look at. Amounts are in kobo. `owed` is what the person's payslip before carried forward, `brought` what this one started from (each payslip's
explanation keeps it), `taken` what came off this pay, `carried_on` what was left for the next.

- **Brought in more than was owed:** a settled balance came back. `taken` came off this payslip, and `carried_on` comes off later ones, which look right on their own: add
  up what was taken from here on. Pay it back on the next run as an earning. Ask the accountant how to treat the repayment for tax.
- **Part of what was owed is missing:** it is still owed, and may be deducted only within the rules in docs/RULES_NIGERIA.md (Labour Act, and 3 months for an overpayment).
- Something to look at isn't proof: a run approved out of order can show here too.
- Posted payslips are never edited.

## Type checking and memory

The website build checks the types of the app without the test files (`tsconfig.build.json`, set in `next.config.ts`): 3.5 GB
instead of 4.5 GB on 23 Dec 2026, under Node's 4 GB default. `pnpm typecheck` checks everything, tests included, with a 6 GB
limit, and runs in CI on every push. If the build stops with "JavaScript heap out of memory", measure with
`node --max-old-space-size=7000 node_modules/typescript/bin/tsc -p tsconfig.build.json --noEmit --incremental false --extendedDiagnostics`.
