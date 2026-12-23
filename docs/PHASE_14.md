# Phase 14: team chat

**Status: approved (owner, 22 Dec 2026: "Yes to all your suggestions, build and merge").** All 11 decisions below take the recommended
answer, the rule 8 change for phone alerts included (CLAUDE.md is changed in slice 14.5). Each slice merges once CI is green and its security
review is addressed. The lawyer's questions stay open and are answered before a live customer uses chat. The approval covers no new paid
service: Supabase Pro stays the owner's step at launch.

**Built and merged, 23 Dec 2026:** 14.0 to 14.7 and the morning brief (14.3 #299, 14.4a #301, 14.4b #304, 14.5 #298, 14.6 #308, 14.7 #310 and
#312; ML.1 #300, ML.2 #302). **Still open for team chat, and nothing else:** the owner's test on two real phones, and the lawyer's words for the
notice.

**The idea:** people in one company message each other inside Metalira Ops, one to one and in groups, on the computer and in the worker
app. Groups fill themselves from what the app already knows: teams, sites, departments and projects.

## How it works

| Part | What it does | What we use |
|---|---|---|
| Message store | Keeps every message, group and "read up to here" mark | Our Postgres database, with the same company separation (RLS) as everything else |
| Live delivery | Makes a new message appear without a refresh | Supabase Realtime (private channels). In our Supabase service, not used by the app today |
| Files | Photos and documents in a chat | Supabase Storage, a private bucket, short-lived links |
| Phone alerts | Tells someone about a message when the app is closed | Web push from our own service worker. New, and needs a change to rule 8 |
| Poor network | Reads recent chats offline and sends when back online | The worker app's existing offline store (Dexie) and service worker |

**How one message travels**

1. Ada presses Send. The server checks that Ada is signed in, in that company and in that chat, then saves the message once.
2. The database sends a small "something new in chat X" signal on each member's own private channel. The signal holds no message text.
3. Each open app fetches the new message under that person's own access. Someone removed from the chat gets nothing, even if their screen
   was still open.
4. Anyone without the app open gets a phone alert, if they turned alerts on.

The text stays out of the signal on purpose. Realtime checks access when a person connects and again when their sign-in is renewed, not on
every message, so the fetch is where access is always checked.

**It is private between companies, not end-to-end encrypted.** Messages are encrypted in transit and on disk, but the service can read them
as it can the rest of the database. The app must never say otherwise.

## What is needed

**From the owner**

- Done, 22 Dec 2026: the decisions below, and a yes to changing rule 8 (notifications were email or an in-app inbox item only).
- Supabase Pro before live customers use chat (already planned at launch). The Free plan allows 200 people connected at once.
- The employment lawyer's view on: a chat notice for staff, how long to keep messages, when a company may read a reported message, and
  messages outside working hours. These are questions, not answers we can fill in.

**To build**

- Tables: conversations, members, messages, attachments, reactions, read marks, reports, push subscriptions.
- Realtime switched on with public access off, and access rules for each person's channel.
- A key pair for web push, kept on the server only.
- Chat screens for the manager app and the worker app.
- An addition to the privacy notice, the data copy, company deletion and the DPIA.

No new company or paid service is needed.

## Running cost

Supabase's published prices, 22 Dec 2026. Chat shares these limits across all customers.

| | Included in Pro | After that |
|---|---|---|
| People connected at the same moment | 500 | $10 for each further 1,000 |
| Live signals a month | 5 million | $2.50 for each further million |

Each member has their own private channel, so a message to 10 people counts as about 20 signals: 10 sent and 10 received. (An earlier
version of this plan said 11, which is the count for one shared channel.)

**What chat adds each month**, on top of the plans the app already needs. Assumes 2.5 staff for each person connected at the same moment,
20 messages a person a day, 26 days, 10 people a chat, one message in 20 with a file of about 300 KB, and 12 months of messages kept.

| Connected at the same moment | Staff in all | Live signals and connections | Files, data transfer, disk | Bigger database server | App server | Added a month |
|---|---|---|---|---|---|---|
| 100 | 250 | $0 | $0 | $0 | under $1 | about $0 |
| 500 | 1,250 | $20 | $0 | $50 | $2 | about $70 |
| 1,000 | 2,500 | $62 | $4 | $50 | $4 | about $120 |
| 5,000 | 12,500 | $362 | $109 | $200 | $20 | about $690 |
| 10,000 | 25,000 | $738 | $242 | $400 | $39 | about $1,420 |

The server sizes are estimates until the load test in 14.7. Past 500 connected at once the Supabase spend cap must be off. Pro without a
spend cap allows 10,000 connections and 2,500 signals a second; the 10,000 row's busy moments are estimated at about 1,400 a second, so
going further needs Supabase to raise the limits. Cost follows use: twice the messages is about twice the signals and files.

Web push has no charge per message. Photos and files are made smaller first and capped.

**Pay runs in chat:** a message can carry a link card to a pay run. It shows the run's name and status only, and opens only for people who
may already see that run. Pay figures and payslips are never copied into a chat by the app.

## Decisions (all approved as recommended, 22 Dec 2026)

| # | Question | Recommended |
|---|---|---|
| 1 | Who can message whom? | Managers can message anyone in the company. Workers can message their team, supervisor, line manager and HR, not every colleague |
| 2 | Who makes groups? | Team, site, department and project groups fill themselves. Managers can make others. Workers can't |
| 3 | Can the owner or HR read private chats? | No. They see a message only when someone in the chat reports it, and that is recorded |
| 4 | How long are messages kept? | 12 months, then deleted. Lawyer to confirm |
| 5 | Can people edit or delete? | Edit within 15 minutes, marked "edited". Delete shows "message removed". Reported messages are kept |
| 6 | Phone alerts? | Yes, off until each person turns them on, with names but no message text on the lock screen. Needs the rule 8 change |
| 7 | Quiet hours? | Workers get no alerts outside their shift, managers choose their hours. "Urgent" from a manager still gets through |
| 8 | Is it on for everyone? | Off by default. The owner turns it on, for managers only or for everyone |
| 9 | Which subscription plans? | All plans except Services, no extra charge at first |
| 10 | Does Lira read chats? | No |
| 11 | Voice and video calls? | Not in this phase. They need a separate paid service |

## Slices

| Slice | What people get | Size |
|---|---|---|
| 14.0 Foundations | Tables, access rules, the on/off switch, live signals, limits. Nothing visible except the switch | Large |
| 14.1 Manager chat | One-to-one and group chat on computer and phone: unread counts, read marks, search by person or group | Large |
| 14.2 Worker app chat | The same, light on data, with recent chats offline and sending once back online | Large |
| 14.3 Automatic groups | Team, site, department and project groups that follow joiners, movers and leavers | Medium |
| 14.4 Photos, files, reactions, mentions | Attachments with safety checks, @name, replies | Medium |
| 14.5 Phone alerts and quiet hours | Alerts with the app closed, after rule 8 changes | Medium |
| 14.6 Safety and records | Report a message, block one-to-one, keep and delete rules, data copy, company deletion, the notice | Medium |
| 14.7 Sign-off | Whole-phase security review, a load test, a test with real phones on slow data | Medium |

**First release:** 14.0, 14.1 and 14.2 for the pilot company, with 14.6's report, notice and deletion parts ready before any live customer
uses it. Search inside messages waits until after the first release.

## 14.0 design

Committed before the build, 22 Dec 2026. Checked against Supabase's own documentation through its search tool (Realtime authorization, Broadcast,
database broadcast), read the same day, and against the local stack's `realtime.send`. supabase.com itself wasn't reachable, so the production
project's "Allow public access" setting couldn't be looked at: it is an owner step below.

**Who a person is.** A login (`user_id`) in one company. A manager login has any manager pack; a worker login is a worker-app login whose
employment has started and is active today. Client approvers are not in chat.

### Tables

| Table | Holds | Notes |
|---|---|---|
| `chat_conversations` | One chat: `direct` or `group` now; `team`, `site`, `department`, `project` with a `source_id` are allowed for 14.3 | One direct chat for each pair (unique index on the ordered pair). `last_seq` numbers its messages |
| `chat_members` | One stay in a chat: joined, left, who added and removed, `from_seq` (the first message they may read) | Rejoining is a new row. `left_at` is set once |
| `chat_messages` | One message with its number in the chat, its sender and the client's key | Text changes only by an edit within 15 minutes or a removal. Unique sender and key, so a resend is the same message |
| `chat_reads` | How far each person has read | Only goes forward |
| `private.chat_message_history` | The words before each edit or removal, for reports (14.6) | No signed-in person can read it, senders included |

Attachments, reactions, reports and push subscriptions come with their own slices (14.4 to 14.6): each brings its own rules, and nothing here
has to change for them. Every table has `organisation_id`, RLS, a guard, a truncate guard and 9.2's deletion bypass. No `area_tables` row: chat
belongs to a person, not to a part of the app a custom role shows or hides.

### Who can message whom

One database function decides, `private.chat_reach(company, from, to[])`. Everything else asks it.

- A manager reaches everyone in the company who can use chat.
- A worker reaches: anyone with the HR pack (a super admin isn't HR for this), their line manager, their crew supervisor, and their team.
- **Team** is any of: the same crew supervisor (their record's line manager is the same worker, who isn't a manager); mapped to the same site or
  office today; or the same department when neither is mapped to a client's site today. A guard company often puts every guard in one
  department, so department alone would mean every colleague.
- A direct chat stays open for both while either may message the other, so a worker can answer a manager who wrote first.
- When neither may any more (a worker changed team), both can read the chat and neither can send. It opens again if they are teammates again.
- Read again on every send, from the records as they are: nothing is copied, so a change counts at once.

### Access

A read or a send needs: a trusted, live session; chat on for the company and for that person; and a current `chat_members` row. RLS on the
tables says the same thing the functions do, with set helpers that run once a statement. Leaving or removal ends reading of the whole chat.
Someone added to a group reads from the moment they joined. No role reads a chat it isn't in: there is no owner, HR or admin branch in any
policy. Suspended, banned, paused (AP.4) and Services companies have no chat at all; a read-only company reads and can't send.

### Live signals

One private channel a person, `chat:<user id>`. The database calls `realtime.send` in the transaction that saves the message, so a signal is
never sent for a message that wasn't saved. The payload is the conversation id only. `realtime.messages` gets one policy, for receiving, on
one's own channel; none for sending, so no client can broadcast on a private channel. Realtime checks when a person connects and when their
sign-in is renewed, not for each signal, so the fetch checks again every time.

### Functions

`set_company_chat`, `chat_switch_preview`, `chat_state`, `chat_contacts`, `chat_start_direct`, `chat_create_group`, `chat_add_members`, `chat_remove_member`,
`chat_send`, `chat_edit_message`, `chat_remove_message`, `chat_mark_read`, `chat_list`, `chat_messages_page`, `chat_conversation`. Definers in
`private` with public invoker wrappers. None works from a Lira card.

### Limits and refusals

20 messages a minute and 1,000 a day (edits count), 20 new chats an hour, 500 people added an hour, 4,000 characters a message, 100 people in a
group.

| Code | When |
|---|---|
| MLCH0 | Through Lira |
| MLCH1 | Chat is off for the company or for this person |
| MLCH2 | The Services plan |
| MLCH3 | You can't message this person (the same words when there is no such person) |
| MLCH4 | That chat or message isn't there for you |
| MLCH5 | The message is empty or too long |
| MLCH6, MLCH7 | Too many messages this minute, today |
| MLCH8 | Too many new chats, or people added, this hour |
| MLCH9 | The group is full, or has nobody else in it |
| MLCHA | An edit after 15 minutes, or a change to a removed message |
| MLCHB | Only managers in the group change it; only managers make one |
| MLCHC | The group's name |
| MLCHD | Chat records are kept as written |
| MLCHE | The same key used for another chat |
| MLCHF | You can read this chat, not send |
| MLCHG | This kind of chat can't be left |
| MLCHH | The last manager in a group leaving the others without one |
| MLCHI | A send in a group no manager is in any more |

A paused feature is MLFK1 and a read-only or suspended company MLSU1, as everywhere else.

## What 14.0 built

Built 22 Dec 2026 on `slice/14-0-chat-foundations`, migration `20270103100000_team_chat.sql`. Nothing shows except the switch in Settings,
Company, Team chat. The design above is as built.

- **Database.** The five tables, `organisations.chat_mode`, the functions, one policy on `realtime.messages`, and three functions restated with
  lines marked "14.0": `private.platform_feature_names`, `private.feature_kill_refuse` (the `chat` off-switch) and
  `private.data_export_tables` (the company export leaves chats out; its README says so).
- **App.** `src/lib/chat.ts` (modes, limits, the personal number warning, which 14.1 shows before sending), `src/server/chat/` (inputs, reads, actions for manager and worker logins,
  the switch) and the form. Registry entries are all `agent: false`.
- **Deleting a company** removes its chats with everything else, with no extra code: the tables carry `organisation_id`.
- **CI** now starts Realtime for the rls job, so the channel tests run against the real service.

**Defaults taken under the owner's delegation, 22 Dec 2026** (say if any is wrong):

1. "Team" is the same crew supervisor, the same site or office today, or the same department when neither is at a client's site today. People
   who only share a line manager with a manager login aren't a team by that alone.
2. A direct chat whose two people may no longer message each other stays readable by both and can't be sent in. It stays open while either
   may message the other, so a manager can always write to a worker and be answered.
3. A worker can't start a chat with a manager who isn't their line manager or HR. That manager can start one.
4. A super admin isn't HR for a worker's list, though they hold the HR pack.
5. Any manager in a group adds and takes out people. A group's name can't change yet.
6. Someone added to a group reads from then on. Someone who leaves or is taken out can't read any of it any more, their own messages included.
7. The audit log records the switch, chats started, groups made, people added or taken out (how many, never who), edits and removals, with
   who did it, and never which chat. It doesn't record each message sent: the message row is that record, and an entry for each would tell an owner who writes when.
   **Owner, 22 Dec 2026 ("Yes to all three", as the coordinator passed it on): approved.** Ordinary messages and read marks get no activity
   log entry; new chats, people added or taken out, edits and removals keep theirs, without the words. This is an exception to the rule
   that every change writes an `audit_log` row.
8. The words before an edit or a removal are kept where nobody signed in can read them, for 14.6's reports.
9. A suspended, banned or paused company, and one on Services, has no chat at all. A read-only company reads.
10. Everyone in a chat sees how far each person has read.
    **Owner, 22 Dec 2026 ("Yes to all three"): yes, as built**, and the notice before first use (14.1) says so in plain words.
11. The limits in the table above.
12. The warning leaves Nigerian mobile numbers alone, because people send those all day; a BVN written like one isn't caught.
13. **A group always has a manager to run it.** Its last manager can't leave until they add another ("Add another manager to run this group
    first"), unless nobody else is in it. If the last one loses access, another manager already in the group runs it; with none, everyone
    in it can still read it, nobody can send, and the screen says why.
14. **Switching from everyone to managers only takes people on the phone app out of their groups.** The owner is told how many before they
    confirm. Switching chat off and on again takes nobody out, because nobody can write while it's off.

**Speed**, with 500 people, 2,000 chats and 200,000 messages, on the local stack while other work ran: opening the
list took 13 to 39 ms, a page of messages 9 to 11 ms, a chat's people 12 ms, sending to a chat of 12 people 13 to 33 ms, and finding people 17
to 41 ms. Sending to a chat of 100 is in the speed test, which fails at 200 ms.

**Left for later slices, on purpose.** An edit or a removal doesn't change a message's number, so 14.1 reads the page on screen again on a
signal, not only what came after. A person whose session is ended keeps an open channel until Realtime next checks it (at the latest when
their sign-in would have been renewed); all it carries is a chat's id, and every fetch is refused. A person's own copy of their data doesn't
hold their messages until 14.6.

**Review fixes** (security review of 61669f1, 22 Dec 2026: no High, 2 Medium, 6 Low), in the same migration:

- **M1. Coming back is a new stay.** Triggers on `memberships` and `workers` end a person's group stays when they lose the right to chat (a
  login removed, employment ended, a start date moved ahead, a role that no longer gives chat) and again when it comes back, which catches an
  end date that passed by itself and someone added at the very moment they were removed. Everyone to managers only ends the workers' group
  stays, with the count shown first (`chat_switch_preview`). Direct chats are left alone. Someone who left no longer shows in a group's list
  of people; what they wrote stays, as "Someone who left" once their login is gone.
- **M2.** No activity log row for chat names the chat (`entity_id` is empty on all of them, group changes included: two managers changing one
  group would have been joined by it), so no two rows show who talks with whom.
- **L1.** `my_chat_ids_whole()` and an index: reading the messages table directly is no longer a look-up per message.
- **L2.** Conversations are locked `for no key update`, so a first read mark never waits for a send.
- **L3.** Someone whose start date is still ahead isn't in chat.
- **L4.** The secret key can't read `chat_messages`.
- **L5.** Default 13 above; MLCHH, MLCHI.
- **L6.** The tables return nothing to a request that comes from a Lira card.

**Owner's steps.** None before merging: chat is off for every company, and the code is safe with "Allow public access" on, because the database
sends to private channels only and the app will listen to private ones only (tested). Before the pilot uses it: Supabase, Realtime, Settings,
turn "Allow public access" off, so nobody can open a public channel and use up the plan's connections.

**How to check on the preview.** Settings, Company, Team chat: off. Turn it on for managers, reload, turn it on for everyone, then off. A super
admin sees the choice and can't change it.

## 14.1 screens

Committed before the build, 22 Dec 2026. Built on 14.0's functions; no new table or permission. It covers both apps with the same screens, so
14.2 keeps only what needs the phone's own store: reading recent chats with no network, and sending after the app was closed.

**Where it is.** Manager app: "Chat" under Home in the menu, with the number of unread messages, at `/app/chat`. Worker app: a "Chat" row on
Home, above the tiles, at `/m/chat`. Neither shows while chat is off for that person. A chat is `?c=<id>` on the same page, so opening one needs
no new page from the server, and the phone's Back button works.

| Screen | 390px | 1440px |
|---|---|---|
| List | The page: search box, New chat, one row a chat (initials, name, last message, time, unread number) | Left column, 340px |
| One chat | Fills the screen, over the app's own bars: back arrow, name, messages, the box | Right column, the list stays |
| New chat | Fills the screen: find a person, or "New group" for managers | Right column |
| Group people | Fills the screen: who is in it, add, take out, leave | Right column |
| Notice | Before the first use on a device, in place of the list | The same |

**A message.** One's own on the right on ink, others' on the left on `surface`. In a group the name shows above the first of a run. A day line
between days; the time inside the bubble. "Edited" beside the time. Removed: "Message removed" in place of the words. Under one's own newest
message: Sending, Waiting for network, Sent, or Read ("Read by 3 of 11" in a group). A failed one says why, with Try again and Delete.

**Sending.** The message shows at once with a key made on the device. One at a time and in order for each chat; the same key on every try, so it
is saved once. No network, or no answer in 20 seconds: it waits and goes by itself when the network is back, while the app stays open. A refusal
(chat closed, too many messages) stops and says so. The number warning comes before sending, in the box's own place: Send anyway, or Change it.

**Staying up to date.** One private channel a person, opened after the page is drawn. A signal reads the list again and, when it is about the
open chat, the part of it on screen (an edit or a removal has no new number). While the channel is down the open page reads every 15 seconds
and says "Reconnecting"; it reads again on every reconnect, when the network returns and when the page is shown again. A hidden page reads
nothing.

**The phone's keyboard.** The chat's height follows the visible part of the screen, so the box stays above the keyboard and the newest message
stays in view. New messages never move the page while someone is reading further up: a button says how many there are.

**Light.** No new library. The realtime client loads after the page is drawn. Text only, 50 messages at a time.

**Not here:** search inside messages, photos and files, mentions, replies, reactions, phone alerts, report and block (14.4 to 14.6).

## What 14.1 built

Built on `slice/14-1-chat-screens`, on top of 14.0. No migration.

- **Screens.** Chat under Home in the manager app (`/app/chat`) and a Chat row on the worker's Home (`/m/chat`), each with the unread number, and
  only for someone who can read team chat now. One screen for both apps (`src/components/chat/`): the list, one chat, New chat, New group, and a
  group's people. What is open is in the address (`?c=`, `?new=`, `&people=1`), so Back works and a tap asks the server for no page.
- **One way in.** `POST /app/chat/api/<op>` and `/m/chat/api/<op>` (`src/server/chat/http.ts`) instead of Server Actions, which run one at a
  time in the browser: a message stuck on a bad network would hold up everything else. The functions behind it are 14.0's. Each call says who
  the page was drawn for, and is refused if someone else has signed in on that phone since.
- **Sending.** A message shows at once, goes one at a time and in order, and is sent again with the same key until there is an answer, so it is
  saved once. "Waiting for network" while it can't go; "Not sent", with the reason, Try again and Delete, when it is refused. It goes on while
  the person uses other pages of the app; closing the app loses it (the browser asks first), until 14.2 keeps it on the phone.
- **Live.** One private channel a person, shared by the menu and the chat, opened after the page is drawn. A signal carries only a chat's id;
  the page then reads again as that person. With no channel it says "Reconnecting…" and reads every 15 seconds. A page out of sight for a
  minute gives its connection back, and a page out of sight reads nothing.
- **Pictures.** A manager sees the profile pictures they already see on other screens; they are asked for together after the initials are drawn.
  Workers see initials, because a worker may not read a team mate's picture.
- **A group and its managers.** The only manager in a group is told to add another before leaving; a group with none says why it is read only.
- **Size.** No new library; the live client loads after the page. Fifty messages at a time, older ones on scrolling up without a jump.
- **CI** starts Realtime for the e2e job too, so the tests with two browsers use the real channel.

**Defaults taken under the owner's delegation, 22 Dec 2026** (say if any is wrong):

1. The notice before first use is remembered on the device, by person and version, because this slice has no migration. Someone reads it again
   on a new phone. 14.6 records the reading in the database, with the lawyer's wording.
2. "Read by 3 of 11" counts people; it doesn't name them. **Owner, 22 Dec 2026: people see who has read a message.** A direct chat says so by
   itself. A list of names in a group needs no new data and can come with 14.3 if wanted.
3. Read marks on one's own newest message are read again every 30 seconds while it waits for readers, because a read sends no signal.
4. Any message a person writes is kept in the box while the page is open, chat by chat; it isn't kept after the app is closed.
5. On a computer Enter sends; on a phone Enter starts a new line.
6. The bell and the worker's inbox don't count chat messages. Phone alerts are 14.5.

**Review fixes (14.1)**, 22 Dec 2026 (security review: no High or Medium, seven Lows, all fixed):

- **L1.** A full re-read lets go of messages older than the ones it read back (at most 250), so one edited or removed further up never keeps
  its old words. They come again on scrolling up.
- **L2.** Everything the open app holds of a person's chat is in one place (`src/components/chat/chat-session.ts`). Signing out, in either app,
  and changing company end it: nothing more is sent, the live channel closes, and the chats, the words in the boxes and the unread number go.
  A message not yet sent is asked about first. Back after signing out shows none of it.
- **L3.** A refused list clears every chat; a chat missing from the whole list is deleted with what was in its box.
- **L4.** Names, titles and messages each keep their own direction (`<bdi>`), so one can't reorder what stands beside it. A group's name takes
  no invisible or direction marks (checked on the server; the database check comes with 14.6). "Manager" shows beside a manager's login.
- **L5.** A message to a chat that is closed to the person shows as "Not sent", with its words, the reason and Delete, in the chat and above the
  list.
- **L6.** No name in a label the error log's click trail could read.
- **L7.** At most one read a second, however fast signals come, and only the newer messages for a plain new one.

**For 14.6:** a signal when chat is switched off or someone's employment ends (today an open page notices within 2 minutes), and the rule for a
group's name in the database with its migration: no hidden characters, and at least one that can be seen (U+3164 and U+2800 don't count, in
the app's own rule too).

**For the lawyer:** the notice's five or six sentences (`src/components/chat/chat-notice.tsx`), with the two questions already asked.

**How to check on the preview.** As the owner, turn on Team chat for everyone in Settings, Company. Open Chat, press New and write to a person.
Sign in as that person in another browser: the unread number is on Home, and an answer arrives in the first browser without a reload. Then
switch the phone to flight mode, send, and switch it back.

## What 14.2 built

22 Dec 2026, on `slice/14-2-chat-offline`. No migration. The worker app's chat works with no network; the manager app is unchanged.

- **Reading with no network.** The phone keeps the 20 newest chats with the last 50 messages of each, in a database of its own (one per person
  and company, apart from the clock-in queue): `src/lib/offline/chat-store.ts`. After the list is read, chats that are missing, behind, changed (all of them after a break in the connection) or
  12 hours old are read one after the other, never marked as read, and not on a phone with data saving on. `/m/chat` with no network opens
  `/m/chat/offline`, a fixed page with nobody's data in it, which reads that copy and shows "saved on this phone" with the time. Signed-in
  pages are still never cached.
- **3 days.** The list is deleted 3 days after the server last gave it, and each chat's messages 3 days after that chat was last read whole, so a
  message removed since is never readable for longer. Any page of the worker app does this when it is opened or looked at again, not only Chat. Words already on a
  screen left open with no network stay there until it is closed. Looking at the copy with no network
  never starts the 3 days again. A clock put back by more than 10 minutes deletes the copy, but a phone whose clock is set back before the app
  is next opened, to a time after the copy was last looked at, can't be told apart: this can't be fully prevented.
- **Saved only after the notice** has been read, and never on a phone low on room. If a clock-in can't be saved for lack of room, every saved
  chat is deleted and the clock-in is saved again: chat never costs anyone a clock-in.
- **Messages wait on the phone.** One written with no network outlives closing the app and goes from any page of the worker app, with the same
  key, so it is saved once. Before one from last time goes, the server is asked whether the person is still in that chat; if not, nothing is
  sent and it says why. After 7 days it isn't sent by itself: the person sends or deletes it. A phone that can't keep it (a private window, no
  room) says nothing about saving, and the browser asks before the page closes, as in 14.1.
- **Shared phones.** Signing out deletes the copy and the waiting messages, after a warning when there are any. Someone else signing in, or a
  session that ended by itself, deletes the copy; the waiting messages stay for their writer for 7 days, never shown to, counted for or sent
  by anyone else, and are then deleted. Accepting an invite on the phone clears the last person's copy and ID card too.
- **Losing access.** Chat closed to the person: the copy goes on the next page of the worker app they open, or look at again, with a network. Taken out of one
  group: that chat goes when they next open Chat with a network, or as soon as a message of theirs to it is refused (added in 14.3). A read that failed isn't a no, and deletes nothing.
- **Less data.** A repeated read carries the mark of the last answer (`have`), and the server answers "same" in 23 bytes when nothing changed
  (measured: a list of two chats was 708 bytes, and it grows with every chat). It still reads as that person first, so a refusal is never
  hidden.
- **The notice** (version 0.2, shown again once) tells workers that recent chats are kept on the phone. 14.6 owns the final text.

**14.1's re-check, six Lows fixed here (N4 is on 14.6's list):** a list read that lands after chat ended doesn't bring the unread number back, and
a failed change of company listens again (N1); the sign-in and no-access pages end chat and delete every saved copy, whichever sign-out led
there (N2); a chat let go while a read was on its way isn't kept again (N3, `mark` in `chat-session.ts`); a page of older messages is
dropped when the chat was read again meanwhile (N5); a failed read is tried again after 3 seconds, then with longer pauses up to a minute (N6).

**Claude defaults under the owner's delegation, 22 Dec 2026:** 20 chats and 50 messages; 3 days to read and 7 days to send (the 3 was the
coordinator's change from 7); a waiting message is deleted after those 7 days once someone else uses the phone; one's own is kept until its writer sends or deletes it; the manager app keeps nothing.

**Accepted:** a phone with no network can't know that someone was taken out of a chat or left the company. It shows the copy until it has a
network again or the 3 days end. The copy isn't encrypted, as the clock-in queue isn't: someone who can unlock the phone can read it.

**How to check on the preview.** As a worker, open Chat once, then switch the phone to flight mode and open the app again: Chat, your chats and the
time they were saved. Write a message, close the app, switch flight mode off and open the app: it goes. Sign out, switch flight mode on: no
chats.

## 14.3 design and what it built

23 Dec 2026, on `slice/14-3-auto-groups`, migration `20270107100000_chat_auto_groups.sql` (owner, 23 Dec 2026: "Let's continue with team chat, build
and merge").

**Which groups, and who is in them.** Each kind is off until an owner turns it on, with the count shown first.

| Kind | In it |
|---|---|
| Team | A crew supervisor on the phone app, everyone who reports to them, and the person the supervisor reports to |
| Place of work | Everyone mapped to an active site or office today, and the people they report to |
| Department | Its people and those of the departments under it (as 12.6 reads a department), its head, and the people they report to |
| Project | Its manager, its members and everyone mapped to it, until it is done or cancelled |

Only people who can use chat are in one, so never a client's people. A group starts once it has 2 people. Its name is read from the record each
time; two active sites with one name also show the client's to a manager, and only the state to anyone else.

- **One rule, read each time.** `private.chat_group_places` says who belongs where from the records as they are. Every read and send asks it, in the
  functions and in the policies, and so does the signal for a new message: someone who moves loses the group at once, before any job runs.
- **Stays follow.** `private.chat_sync_groups` ends the stays of those who no longer belong and starts the newcomers' at the next message, so coming back
  is a new stay, as in 14.0.
- **An import never waits for chat.** Triggers add one row a transaction to a queue. A job (pg_cron, each minute) empties it: 20 companies a run, and
  none started after 10 seconds. With nothing waiting it looks at one empty table. Each hour every company with groups is asked for, for dates that
  pass. Opening the chat list settles one's own groups straight away. A paused company keeps its place in the queue.
- **One company never holds up the others.** Each has its own transaction, so its locks go as soon as it is done, and at most 30 seconds. One that
  fails is left for 2 minutes, then longer, up to an hour. The admin portal's System page counts those waiting and those failing. pg_cron's run
  history is pruned for every job: 3 days for runs that worked, 90 days for those that failed.
- **Who writes.** For each kind: everyone, or only managers and supervisors (MLCHJ). Above 100 people it is always the second, and the group's people
  list shows only those who write, with the full count.
- **Nobody adds, takes out or leaves by hand** (MLCHB, MLCHG). Anyone can mute a group for themselves (`chat_mutes`, read only by them): its messages
  leave the unread number, and 14.5 sends no alert for it.
- **What people see of each other:** a name, and "Manager" or "Supervisor". A worker sees no job title. Someone on leave, or with a query, looks no
  different. Sharing a group doesn't let two people message each other one to one.
- **The activity log** holds the switch and nothing else: the change that moved someone is already there.
- **A closed site, department or project,** a kind turned off, or Projects or Clients and billing switched off closes the group. A site opened again
  gets the same group, read from then on.

**Defaults taken under the owner's delegation, 23 Dec 2026** (say if any is wrong):

1. The owner, HR and operations managers aren't put in every group. They are in one only through a record: someone in it reports to them, they head
   the department or they are on the project. Each can still message anyone.
2. A department's group includes the departments under it, so someone can be in up to three.
3. Teams are crews with a supervisor on the phone app. A manager's direct reports aren't a team group; that manager can make one.
4. A group without a manager in it still works: the app runs it, and its people may already message each other or work side by side.
5. A group nobody has written in sits at the foot of the list.
6. Over 100 people, only managers and supervisors write.
7. "Everyone writes" and "only managers and supervisors" are set for a kind, not for one group.

**Accepted:** someone who leaves a group and comes back before the job has run, without opening their chats meanwhile, keeps one stay and can read
what was said while they were away. That is normally within a minute; it is up to an hour for a company whose job is failing, and for a date that
passed by itself. While they are away they read nothing.

**Speed**, 500 people in 50 sites, one department and 40 crews, on the local stack: mapping 490 people at once took the same with chat's trigger as
without it; the job took 130 ms when every group was new and 30 ms when nothing had changed; opening the list 12 ms.

**Review fixes** (security review of 7a3ac13, 23 Dec 2026: no High, 1 Medium, 6 Low), in the same migration: each company in a transaction of its own
(M1); the company's row before its chats when stays change (L1); this section's words on the gap, and a paused company's place kept (L2); one's
own groups read while holding the lock (L3); the tables give who is in a chat now, not who was and when, nor how far they had read, and in a group of
over 100 only oneself (L4); no client's name for workers (L5); failed runs kept 90 days (L6). A manager's login that outlives their own employment no
longer counts as a head or a boss. `private.chat_recipients` is the one rule for who a message is for.

**Two bugs from 14.2 fixed here,** found through a browser test that failed twice in CI:

- Someone taken out of a group, whose waiting message was then refused, kept that group's saved words on the phone until the chat list was next
  read, up to 3 days with no network. The refusal now takes the chat off the phone at once, and so does the list the server draws with the page.
- Looking whether a phone has a store used `Dexie.exists`, which opens a missing store and then deletes it, and with it one being made at that
  moment: a message just written could go. Chat and the saved ID card now look the name up. The clock-in queue never used it.

**How to check on the preview.** Settings, Company, Team chat, "Groups the app makes": turn on Places of work. As someone mapped to an office, open Chat: the
office is at the foot of the list. Map them somewhere else and open Chat again: the old one is gone and the new one is there.

## What 14.4a built

23 Dec 2026, on `slice/14-4a-attachments`, migration `20270108140000_chat_attachments.sql`. The owner, 23 Dec 2026: "we should be able to send
voice notes, files, documents, photos capped at 10mb". Reactions, mentions and quoted replies are 14.4b.

- **Sending.** The paper clip adds up to 5 photos or a document; they show above the box before they go, with words if wanted. With nothing
  written, the microphone is where Send is. One file a message. A message can hold words, a file, or both.
- **The way in.** Vercel refuses a body over 4.5 MB, so a file goes straight to Storage. (1) `file-start`: the database checks, as the person,
  that they may send in that chat and that there is room, and records the file. (2) The server signs an address for a holding name in the private
  bucket `chat-files`. (3) `file-done`: the server reads the real bytes, checks and cleans them, and writes what it checked under a second name
  that nobody was ever given an address for. The holding object is emptied, not deleted: an address works for 2 hours, and a deleted name could
  be written again (tried on the local stack). (4) The message takes only a file checked under its own key, once. Every step may be asked again
  on a bad network without counting or sending twice.
- **Photos** are drawn again on the device at up to 1,600 pixels (a few hundred KB) with a small one of 320 pixels (about 15 KB). The server
  then keeps the picture and nothing else: no place, camera, comment or colour profile. A picture chosen as a document goes as a photo.
- **Documents:** PDF, .docx, .xlsx, .pptx, CSV and text, by what they hold and not by their name (`src/server/chat/file-check.ts`). **There is no
  virus scanner** (a paid service). What is refused, as far as it can be seen: macros, ActiveX, OLE objects, files inside that aren't clean Office
  files, data connections, DDE and INCLUDE fields in any part, and anything that loads from outside by itself; a PDF with JavaScript, something to
  launch, a file inside, rich media, a form that sends itself or an XFA form, looked for in the whole file and in its packed objects; a PDF locked
  with a password, or whose packed objects can't be read, because it can't be looked at; a CSV cell that starts a program. Ordinary links, and
  Excel's links to other workbooks (Excel asks first), are allowed. HTML, SVG, scripts, programs, archives and old .doc, .xls and .ppt are
  refused, with what to do instead. Every download asks first, says files aren't scanned, and is saved, never opened inside the app.
- **A file made to be slow** can't hold anything up. The check stops at the first thing refused, with limits on what it unpacks and reads (20 MB of
  packed PDF objects; an Office file 100 MB in all, 10 MB for one part read as words, 30 MB for all of them, 5,000 parts; a part nobody reads is
  unpacked a little at a time and let go), counts every buffer it makes to 150 MB, and runs in a thread of its own for 4 seconds at most: stopped
  means refused. Two at once in one copy of the server and four waiting; after that the message waits and tries again. The thread runs one string
  kept in the repo: **after changing the check, run `node scripts/build-chat-checker.mjs`** (a unit test fails until it is).
- **Voice notes:** up to 5 minutes (enough to explain something, short enough to be listened to), one channel at 32 kbps, about 240 KB a minute.
  MP4 with AAC when the browser can record it, because every phone plays it; WebM with Opus otherwise, which iPhones before iOS 17.4 don't play:
  those say so and offer to save it. The time shows while recording; cancel, or stop and listen before sending. One plays at a time, with a bar and
  three speeds. The server walks the whole recording: one track of sound; tags, titles and padding are blanked, anything else is refused. The browser asks for the microphone at the first press only, and it is let go the moment recording stops, is cancelled, the
  phone is put away or a call comes in (what was said so far is kept). Nothing turns speech into text.
- **`microphone=(self)`** in the Permissions-Policy header, for every page but the admin portal and the public ID card page. Chat pages only
  isn't possible: a page keeps the policy of the address it was first loaded from while the person moves about the app, so anyone who came
  to a chat from Home or from signing in would have no microphone.
- **Opening.** Asked every time, as the person: in the chat now, from the message they joined at, not removed. The address lasts 60 seconds. The
  page holds what was opened in its memory only, and lets go of it with the message, the chat and the session. Workers' phones load small photos
  by themselves (not with data saving on); a whole photo, a voice note and a document only on a tap, with their size shown first.
- **Removing** a message closes its file to everyone at once. The bytes stay 7 days where nobody signed in can open them, as 14.0 keeps the
  words, so a report made soon after still has them; then the hourly job deletes them. `private.chat_file_held()` is 14.6's place to
  keep a reported one longer. The file's name goes with the words to `private.chat_message_history`.
- **No network** (worker app): a photo or voice note up to 1.5 MB waits on the phone with its message, 10 MB in all, under 14.2's rules for
  shared phones. A document waits only while the app is open. A clock-in that finds no room first deletes the saved chats, then these files; the
  person is told. The saved copy of a chat keeps a file's name and size, never the file. A slow file never holds up words in the same chat, and
  after 5 tries it asks the person instead of using up their data.
- **Everything else** goes through 14.0's one check (`private.chat_caller`): off, managers only, Services, suspended, banned, paused by AP.4,
  read-only (opens, doesn't send) and Lira. Deleting a company deletes the rows and its Storage folder; the company export leaves files out as it
  leaves chats out. No audit row for a file sent, as for a message (owner's exception, 22 Dec 2026); a removal keeps its row, without a name.

**Limits.** 10 MB a file (the app, the database and the bucket each refuse more). Production shares 1 GB of file storage between every customer
on Supabase's free plan, so:

| Limit | Now | When it is reached |
|---|---|---|
| A person, a day | 100 files, 50 MB | MLFI3: messages still work, try tomorrow |
| On their way at once | 10 a person, 20 a company (5 in its trial), 40 in all | MLFI8, MLFIA: it waits and tries again |
| A company, a day | 1,000 files | MLFI9 |
| A company, kept | 100 MB; 25 MB in its trial | MLFI4: remove some, or ask Metalira |
| All chat files | 300 MB | MLFI5: files can't be sent just now, messages still work |
| All files of the app | chat stops at 750 MB | MLFI5: so chat stops first, and payslips, invoices and photos of clock-ins have the rest |

A file on its way counts as 10 MB for all customers, whatever its sender said, because its address would take that much; more than was said is
refused. One nobody sent is let go 3 hours after it was begun by an hourly job of its own (`/api/cron/chat-files`), and a phone that was away can still send it.

The last three are one line of SQL (docs/OPERATIONS.md "Chat files"). Managers see their company's use in Settings, Company, Team chat, and in the
paper clip's menu from 80%. Admin portal, System, "Chat files" shows all of it, with an alert there and on the overview from 80%. What counts is what is really in Storage, not what a browser said.

**Claude defaults under the owner's delegation, 23 Dec 2026** (say if any is wrong): the limits above; 5 minutes for a voice note; 5 photos at
a time; photos always made smaller, with no "send the original"; locked PDFs refused; removed files kept 7 days (the coordinator's change from
"at once"); documents don't wait on the phone; the notice is version 0.3, so everyone reads it once more, because a voice is new.

**Accepted:** a check isn't a scan: a clever file can still get through. A person can keep a copy of what they opened, and an address copied
in its 60 seconds works for anyone until then. A Word, Excel or PDF file keeps its author's name, and pictures
inside it may keep where they were taken: people are told so in Help. Someone who sends the app's own requests by hand can take the 40 places for
3 hours, and files wait meanwhile; words don't. A voice note's length is what the sender's browser said (it only moves the bar).

**Review fixes** (security review of 770db82, 23 Dec 2026: 1 High, 2 Medium, 7 Low, all fixed): H1 the check's limits and its own thread; M1 the
whole PDF is searched, any stream that may hold objects is unpacked to its own end, tags are found whatever their prefix, every part of a Word
file is read, the main part must be in its own folder, and CSV cells are looked at; M2 the unfinished files above. L1 a file is marked given up
before its bytes go, and only then; L2 each try has its own name for the small photo; L3 a photo is at most 4,096 pixels a side; L4 the whole
recording is walked; L5 what is left where a file was uploaded is emptied twice over and counted; L6 a file's name is never in an address; L7
trials have a smaller share, and the portal an alert. The reviewer's examples are tests (`tests/unit/chat-files.test.ts`), with time and memory
measured at the full limits. One difference: names in a PDF aren't counted to 200,000, because they are no longer collected (one pass), and large real PDFs pass
that number.

**Second look** (same reviewer, d887976; fixed 23 Dec 2026). Office parts are read by a small strict reader (`file-check-xml.ts`): what two readers
could take differently is refused (the same attribute twice, CDATA, a DOCTYPE, unknown references, a padded first line), and a field cut by a
comment is put together again. A PDF is read piece by piece, and the two names that say a stream packs objects are refused wherever that
reading doesn't meet them (a comment, words, another stream's bytes), so none is passed over. A CSV formula runs to the end of its line. A file on
its way ends 3 hours after it was begun, touched or not; 5 at a time for a company in its trial. A server started with `--max-old-space-size`
ignores the thread's own limit on memory: the count above holds in any case, and the log says so once.

**A company's own Word template** (letterheads) is accepted when the document says it was kept on a computer: a drive letter, `file:///C:/…`,
`file:///Users/…` on a Mac or a bare file name. One that could be fetched (http, ftp, a server's share, any other address, odd encodings) is refused, and so is one reached through
a relationship under another name. A Mac's `/Volumes` is refused too: it is
often another computer.

**Ordinary files still pass:** 35 of 35, tried 23 Dec 2026 in the thread (36 to 186 ms each), none kept in the repo.

| Made by | What |
|---|---|
| This app (@react-pdf) | An invoice, a payslip, a receipt, a service report; the people import workbook, a bank statement workbook and a CSV (made-up data) |
| LibreOffice 24.2 | PDFs of a Word, an Excel and a PowerPoint file, and a tagged PDF/A; two .docx, one .xlsx with a chart, a picture and notes, one .pptx |
| Chrome | A printed page with an outline, a link and a form field |
| ReportLab, Pillow, ImageMagick, pypdf | A form with an outline, a plain page, a grey scan, a 3-page scan, a colour scan, a fax, two files joined |
| Packed as Word and Acrobat pack them (PDF 1.5, an index with a predictor) | Three of the PDFs above, one of 10 pages |
| xlsxwriter, openpyxl | Charts, pictures, notes, links to the web and to another workbook, drop-down lists, a table, a picture in the header |
| python-docx, pandoc, Word's own template | Links, header and footer, contents, page number, date and mail merge fields, a picture, an embedded workbook with a chart |
| python-pptx, pandoc, PowerPoint's own template | A chart with its table, a picture, notes, a link |

Not tried: a file saved by Word, Excel or Acrobat themselves (none on this machine).

**Urgent (14.5)** works with a file: `chat_send_urgent` takes one too, and a voice note recorded with Urgent on is urgent. Of several photos sent
together only the first is urgent, because each counts against 3 an hour and one alert is enough. An alert never says that a file came.

**How to check on the preview.** As the owner, turn on Team chat, open a chat, press the paper clip and send a photo and a PDF. Press the
microphone, talk, press Stop, listen and send. In another browser, as the other person: the photo shows small and opens large, the PDF asks before
it downloads, the voice note plays. Remove the photo: it goes from both. Try a .doc and a PDF with a password: each says what to do.

## What 14.4b built

23 Dec 2026, on `slice/14-4b-reactions`, migration `20270109110000_chat_replies_reactions_mentions.sql`. The owner, 23 Dec 2026: "And quote
reply individual messages in chat".

- **Replies.** Any message can be answered with a quote: Reply in its menu, or a swipe to the right on a phone (an extra, never the only way). The
  quote (who, and the first two lines, or the kind of file) stands above the box with an X, then above the answer. Pressed, it leads to the
  original, reading up to 1,000 older messages back, and marks it for 2 seconds. It works with a file or voice note as the answer, and with no
  network: the phone keeps the original's number with the waiting answer, never its words.
- **What is stored** is the original's number in the same chat (`chat_messages.reply_to_seq`), so it can't point into another chat. Its words are read
  from it each time: an edit shows, a removal says "Message removed", and "An earlier message", with nothing else, is what someone reads who
  joined after it, or once it is deleted after 12 months (14.6).
- **Names.** "@" in a group offers its people; the keyboard works too. The words stay plain text; `private.chat_mentions` holds the people chosen. A name
  typed by hand is only words. It stands out while it is in the words and the person is in the chat; after they leave it reads as words.
  In a group too big to list (over 100), only those the list shows can be chosen. A manager names up to 20 people in a message, anyone else 5.
- **@everyone:** managers only, 5 times a day in all their chats together. The box says what it does before it goes.
- **Reactions:** OK, Done, Thank you, Funny and Sorry, as drawn icons with their names: no emoji in our own screens (docs/DESIGN_SYSTEM.md), though people may
  type them in a message. One a person for each message. Pressing the count says who; in a group over 100 only managers see names, others how many. Also
  where only managers write: it is how the others answer there. They need a network, and 30 changes a minute is the most.
- **Telling the others.** A reaction signals the open screens of up to 25 people; in a larger chat only the message's writer, because 300 people pressing OK
  would send 90,000 signals. One put on and off again signals once in 30 seconds. The rest see it at their next read, 2 minutes at most with the chat open.
- **Phone alerts:** a name, @everyone or an answer to one's own message gets through a mute in a group, and nothing else: hours stay hours, and it is still 1
  alert until the chat is read. The alert says "mentioned you", "replied to you" or "mentioned everyone", never the words. In a chat between two people a mute
  holds, or anyone could get round it by quoting. A reaction never alerts. The alerts go 4 seconds
  after a message, by its words then: an edit in that time decides who is named; a later one alerts nobody.
- Never through Lira, and no row in the activity log, as for a message.

**For whoever builds a copy of someone's messages, or a report (14.6):** a reply holds only its own words. Copy those, and never the original's: at
most say that it answered a message. `chat_message_extras` is for the reader on screen only.

**Claude defaults under the owner's delegation, 23 Dec 2026** (say if any is wrong): the five reactions; 20 and 5 names a message (5 is the coordinator's, 23 Dec 2026); 5 times a day for @everyone and its place with
managers only; names hidden in big groups; a mute that holds in a chat of two.

**Accepted:** after someone's name is changed, older messages that name them show it as plain words. An answer to a message far back can say it is too far to
show. A quote of a message that was changed or removed while a phone had no network shows the old words until it next reads the chat, as the message itself does.

**How to check on the preview.** In a group, press the dots beside a message, then Reply, and send. On the other side, press the quote. On a phone, swipe a
message to the right. Type "@" and choose a person; as a manager choose everyone. Press the dots and OK, then press the count.

## What 14.5 built

23 Dec 2026, on `slice/14-5-phone-alerts`, migration `20270108100000_phone_alerts.sql`. Rule 8 in CLAUDE.md now allows a phone alert for team
chat and the morning brief (owner, 22 Dec 2026: "Yes to all your suggestions, build and merge"; 23 Dec 2026: "Let's continue with team chat,
build and merge").

- **What a person gets.** Me, Phone alerts in the worker app; Settings, Your account in the manager app; and a link to it in Chat. The browser's
  question comes only when they press the button. "Ngozi Eze sent you a message", or "Ngozi Eze sent a message in Night team"; with names
  hidden, "You have a new message". Never a word of the message. Pressing it opens that chat. It goes from the lock screen once the chat is read.
- **One alert a chat until it is read.** None to the writer, to someone who has read it within 4 seconds, to someone who muted the chat, or on
  a device where the app is on screen.
- **Hours (decision 7).** A worker: from 30 minutes before a shift to 30 minutes after, or up to 2 hours after while still clocked in; or clocked in with no shift, for at most 16 hours. With no shift from 7 days ago to
  14 days ahead: the company's working hours (Settings, Company, Team chat; 08:00 to 17:00 until an owner changes them) on their usual working
  days, not on a public holiday or on leave. A manager: the hours and days they choose, 07:00 to 20:00 every day at first. A message
  held back is never alerted later: the unread number is there when they open the app.
- **Urgent.** A manager presses the bell beside the box. It comes through hours, a mute and an earlier alert. 3 an hour and 10 a day for each
  manager, and outside a person's hours at most 3 a day from everyone together: the rest wait in Chat like any other message. The box says it may
  not ring for everyone. Readers see "Urgent from" and the name; the activity log says how many people, never who or which chat.
- **Sending.** After the answer to the person who wrote, in the same run (`after()`), so it never slows or fails a message. The
  database claims who gets one, 100 people at a time, in the statement that notes they were alerted: two runs at once alert nobody twice, and a
  message sent again alerts nobody again. Everything is asked then, not when the message was written: still in the chat, chat on, company
  not held, sign-in still there. Who is in a chat is one rule, `private.chat_recipients`, which the live signal uses too: someone moved to another
  site gets nothing from the old site's group, before any job has run. It goes on until everyone is told or 48 seconds are up; whoever nothing
  reached may be told of the next message. A lost alert is lost. No package and no company in between: `src/server/alerts/web-push.ts` holds the
  encryption (RFC 8291) and the signature (RFC 8292), tested against the standards' own examples.
- **A device's address is a secret.** The five new tables are in the private schema: no signed-in person and no API key reads them, and no
  export holds them. The address goes in by one function and comes out only to the server that sends. It is taken out of error reports, and no log
  line holds one. Only four push services are ever asked, by exact host over https (`src/lib/alerts/push-hosts.ts`, and the same rule in the
  database), and no redirect is followed.
- **A shared phone.** A device belongs to one person and one sign-in. Signing out, a sign-in page, an accepted invite and every page someone
  else is signed in on turn the last person's alerts off, in both apps. If one still arrives, the service worker compares its mark with whose
  phone this is now and shows nothing. Alerts already on the lock screen go too. An ended sign-in gets none from that moment; its row goes with the daily tidy. A lost job or login takes the
  device away at once, and so does an address the push service no longer knows. At most 5 devices a person.
- **Service workers.** The worker app's own shows its alerts. The manager app has a second, small one at `/app/`, registered only while
  alerts are on: it has no fetch handler and keeps no page, so it can't hold back a new version or touch `/m`.
- **The morning brief's alert** goes the same way: "What ML.2 built" below.

**Defaults taken under the owner's delegation, 23 Dec 2026** (say if any is wrong):

1. The 30 minutes around a shift, the 4 seconds, 5 devices, and a push service keeping an alert at most 30 minutes for a phone that is off.
2. No rota means no shift from 7 days ago to 14 days ahead. A worker with a rota gets none on a day off, urgent aside.
3. Hidden names hide the group's name too. Names show at first.
4. Urgent comes through a mute, reaches managers outside their hours as well, and rings a person at most 3 times a day outside their hours (the
   coordinator's decisions).
5. Signing out turns alerts off on that device (for a manager on all of them, because it signs them out everywhere), and the person turns them on again after signing in: safer on a shared phone.
6. Turning alerts on and off and changing the choices are in the activity log, without the device, at most 20 an hour for one person.
7. Someone in two companies turns alerts on in each. The alert names the company, and pressing it opens Chat in the company they are in.
8. Managers can add the app to an iPhone's home screen (`public/manager.webmanifest`), because alerts on an iPhone need it.

**Phone alerts: the owner's steps.** Until these are done nothing shows and nothing is sent. The key is one secret; the public half is worked out from it.

1. On the Windows PC open PowerShell and paste this. It makes the key and puts it on the clipboard; nothing is shown.

   ```powershell
   $b = New-Object byte[] 32; $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard; Remove-Variable b, r
   ```

2. In Vercel open the project, Settings, Environment Variables, and add `PHONE_ALERTS_PRIVATE_KEY`. Paste the key as its value. Tick **Production
   and Preview**, mark it Sensitive and save. The same key in both. Never paste it into chat, an email or a file.
3. Copy something else, so the key leaves the clipboard. Then redeploy.
4. Check: open Chat, press Phone alerts and turn them on. Write to yourself from another person's login, with the app closed.

Changing the key later stops everyone's alerts until each person turns them on again. Change it only if it may have been seen.

**How to check on the preview.** With the key set: turn alerts on as a worker inside working hours, close the app, and write from a manager's login. An
alert comes within about 10 seconds. Write again: none. Mark one Urgent: it comes. Sign out on the phone and write again: none.

**Accepted.** A phone that was off keeps the 30-minute limit but may show an alert after it was read elsewhere. Browser makers' push services see
that a device got an alert and when, not what it says. A phone set to silent, or to save battery, may show alerts late or not at all. An
Android phone may say the site was updated in the background when an alert for the last person arrives and nothing is shown. An urgent ring that didn't
get through still counts as one of the person's 3 that day: giving it back could ring them more often than the limit says. When a push service
doesn't answer, the alert counts as sent (ML.2): it may have arrived, and one missed is better than two.

## 14.6 design and what it built

23 Dec 2026, on `slice/14-6-safety`, migration `20270109120000_chat_safety.sql`. All its tables are in the `private` schema: only its functions read
and write them.

**In plain words: messages are encrypted on their way and where they are stored. They are not end-to-end encrypted.** Metalira Ops stores them and
could read them. No screen, help page or notice may say or suggest otherwise.

**Reporting**

- Anyone in a chat can report someone else's message they can read, for as long as it is kept, one removed since included. A reason from a short
  list, words if they like. One report for each message and person, 10 a day.
- **Added back, or chat switched off, hides nothing.** Someone can report from every stay that ended in the last 7 days, in that chat again or not.
  **Accepted limit:** in a group the app made, a stay ends when the app's job ends it, which can be after the person stopped belonging. What was
  sent in between can still be copied into their report; none of its words reach them.
  When an owner switches chat off, or to managers only, people still employed can report what they could read until then, for 7 days.
- **The report keeps its own copy:** the words, and each version before an edit or removal. Editing, removing or the 12 months change nothing in it.
  Only the reported message is copied, unless the reporter ticks to add up to 5 either side that they can read; the form says these can be other
  people's. Of those, the copy holds only what anyone in the chat sees now: no earlier versions, no removed words.
- **Someone taken out of a group** can report one person who wrote there, for 7 days. The report copies that person's words among the last 20
  messages they could read. What others wrote is there only as "another person wrote here", unless they tick to add it. They are never shown the
  words again. Without this, someone who bullies and then removes a person would also remove their way to complain. Once a person for each time out.
- **Who sees reports:** owners, super admins and HR who show People, at `/app/chat/reports`, with chat on or off. Never the person it is about: not the
  report, its number or its email, whatever their role. Two logins are one person when they hold or held one employee record, or share an address: a confirmed
  login's, or the employee record's (`private.chat_same_person`). That is decided once, when the report is made, and saved
  with it (`private.chat_report_people`): an address changed later opens nothing and hides nothing. An owner's login
  never counts as the person reported by an address alone, so nobody hides a report from an owner by putting their address on a record. Once a login
  holds an employee's record (a phone login, or a manager's by a clock-in link), only an owner changes its address to or from the confirmed address of
  an owner, super admin or HR login (MLCHU, always-on trigger on `workers`). **Limits:** an owner with a second phone login on a record no other login of
  theirs holds could read a report about that login's messages; a super admin or HR login isn't matched when its own address was changed before the
  report, or when it joins after it, unless it takes the same employee record. A login that takes that record later is refused the report, but still
  sees its older rows in the activity log: those links are fixed when a row is written. When nobody else could look,
  the reporter is told so before sending, and the report waits.
- **What they do:** open it (each opening is recorded), write notes, remove a reported message for everyone, one at a time, close it with a note. Nobody closes a report they
  made while someone else can. **Nobody removes a message they reported themselves, even when nobody else could.** Before removing, the screen says
  that the person may guess who reported, and one to one that they will know. The record says who removed it, not its writer. Each step is a row in `chat_report_events` that nobody edits.
- **The reporter** sees "You reported this", then "Someone has looked at your report". The person it is about is told nothing.
- **Told of a new one:** a row on Home, and one email with no name, words or reason, at most 5 reports a company a day and 2 from one
  person. Those nobody was told of go in one email a company a day, sent by the hourly job.
- **The activity log:** opening, acting on and closing a report are logged, never which one. **Making one writes no row** (owner, 23 Dec 2026, as the
  coordinator passed it on: "Yes, leave it out of the activity log"), because an owner reported on could see who did it. The insert-only
  `chat_reports` row is the record. **The person a report is about doesn't see its rows in the log**, nor in a company export they make: a "report
  opened" that matches none they can see would tell them. Everyone else who reads the log does. (`private.chat_report_log`, `audit_log_select`; owner,
  23 Dec 2026, as the coordinator passed it on: "Yes to both", this and who a worker can't block.) That link holds the person's logins, and is kept as long as the log: for the lawyer.

**Files in a report** (14.4a). The report keeps the file as long as it is kept itself, whatever happens to the message: `private.chat_file_held` tells
the hourly job to leave it (14.7: files of the messages around it go sooner, below). Handlers open it from the report only, by an address good for a minute, and that counts as opening the report. A file its
sender removed is still there for 7 days; reported later, the report says there was one. A message a handler removed reads "Removed by your company", so
nobody thinks its writer took it back; it says nothing of a report. A quoted answer (14.4b) is copied as its own words only, in reports and downloads.

**Blocking,** one to one only. Neither can write, with the same words as any chat whose two people can't message now, and we don't tell the person
blocked, though they see that they can't write: their list, picker and read marks are as before. Nobody blocks HR, and HR blocks nobody. A worker
can't block an owner, super admin or ops manager (owner, 23 Dec 2026: "Yes to both"). Nor can it be done between someone and the person
they report to; a block ends by itself if the other becomes one's boss. Groups are untouched.

**Kept 12 months.** A daily job (01:40 UTC) deletes messages, the words before, ended stays and read marks older than that, and a report 12 months after it
is closed. 2,000 rows a transaction, for 5 minutes at most; what is left goes the next night. A company on hold or closing is left alone. An open
report is kept however old. A file goes with its message at the next hourly run, and its record the night after. The guards allow a deletion only once a row's time is up, whoever asks.

**One's own messages.** Each person downloads what they wrote, as a CSV, from the foot of the chat list, with a file by its name. The copy of a person's data that HR or an
owner makes leaves chat out and says so: putting it in would let them read private chats (decision 3).

**The notice** (version 0.4, a draft): the reading is kept in the database with its version and time. It is never called consent. Everyone reads the
new version once.

**Closing screens.** Switching chat off, or losing it (employment, a login), tells that person's open screens at once; they read again, are refused, and
let go of what they hold.

**A group's name** takes no hidden or direction characters and has something to see (`private.chat_name_ok`, the app's rule too).

**Defaults taken under the owner's delegation, 23 Dec 2026** (say if any is wrong; the lawyer confirms 1 to 3):

1. A report goes 12 months after it is closed.
2. Owners and HR see who reported.
3. 7 days to report after leaving a group.
4. The reporter isn't told what was decided, only that someone looked.
5. Someone whose employment ended can't download their messages, because they can't sign in. A question for the lawyer.

## 14.7 review fixes

23 Dec 2026, on `slice/14-7-fixes`, migration `20270110100000_chat_review_fixes.sql`. The whole phase was reviewed for security: 1 High, 3 Medium, 4 Low.

- **H1, live signals fill the shared database.** Each signal is a row of `realtime.messages`, kept 3 days: 408 bytes with
  its indexes (100,000 measured on the local stack, 23 Dec 2026). Before, one login could cause in a day: about 1 million rows, 410 MB, with reactions; as
  many by adding people one by one to a large group; and with ordinary messages alone (1,000 in groups of 100) 100,000 rows, 41 MB, more in a larger group.
  Now one login causes at most 10,000 a day over all its chats and companies (4 MB), one company at most 15,000, the app's own group job among them, and everyone together 30,000: 12 MB
  a day, 37 MB over the 3 days kept, and inside the free plan's 2 million Realtime messages a month even if somebody receives every one
  (`private.chat_may_tell`, one line of SQL to raise: docs/OPERATIONS.md). Past that nothing is lost but speed: an open screen reads by itself every 2
  minutes, the menu's number too. A reaction, an edit or a removal tells a chat at most once in 10 seconds a person; removals are paced apart, so taking a
  message back never waits for the edit before it. The last change shows at that same reading.
  A person changes 300 reactions a day.
- **M1, a block and small groups.** Two people with a block between them can't put each other in a group they make or run, with the words for anyone
  they can't message, so it says nothing of the block. Groups they share, and the app's own, stay.
  **Accepted:** a manager who isn't part of it can still put both in one group, or add one to a group the other is in.
- **M2, the brief's switch:** 20 changes an hour; a press that changes nothing isn't counted or logged.
- **M3, files opened:** 300 MB a login a day, by the size of what is opened, small photos too. Files in a report aren't counted.
- **L1, files in a report.** The reported message's file stays as long as the report. Those around it go 30 days after it is closed, or 90 days after it was
  made if it stays open. What reports keep has 100 MB of its own beside a company's 100 MB: past it, the files around go, the oldest reports' first,
  never the reported one, and what is still over counts to the company's 100 MB again. In a trial all of it counts.
- **L2, leavers.** An empty chat of two people who both left goes 12 months after its last message; blocks, and readings of the notice, once someone has left and used
  no chat for 12 months.
- **L3, the notice** says that a closing or held company's messages can be kept longer, and names super admins. It stays version 0.4: chat was off for
  every company, so nobody had read it.
- **L4, trials:** every company in its trial together keeps at most 100 MB of chat files.
- **When 200 people are online** (the free plan's most), the next one's live channel is refused. Their open chat then reads every 15 seconds and
  tries the channel again, up to every 30 seconds.

The admin portal shows today's figures and warns at 80%, for everyone and for the busiest company.

**When a company's 15,000 signals run out:** at this plan's own figures (20 messages a person a day, 10 people in a chat) with 75 staff using chat; or with 15 messages to
a group of 1,000. Raise the numbers with the plan before a company that size joins.

**Second look at a35318e** (23 Dec 2026; M1 to M3 and L2 to L4 confirmed), all fixed:

- **What messages store** had no company limit: ten logins could fill the 500 MB database in about three days. Now 1 MB a login and 10 MB a company a day, every version of an edited
  message counted, with about 500 bytes for each message's own row. The admin portal shows the real size of the database and warns at 80%.
- **Reports can't be used to fill the store:** what they keep past their room counts again (L1 above).
- **Urgent** checks its limits before anything is stored.
- **Losing access** always tells that person's open screens, whatever the day's count: taken out of a group, chat switched off, employment ended. So the owner's switch has its own
  limit: 20 changes a day.
- The note of when a person last reacted, edited or removed in a chat goes after a day.

**Accepted:** three logins in two companies can use up everyone's 30,000 signals for a day: chat then shows new messages within 2 minutes instead of at once, for everyone, until midnight UTC. Phone alerts
are unaffected.

## 14.7 load test

23 Dec 2026, on `slice/14-7-signoff`, migration `20270110125000_chat_speed.sql`. Who may read or do what doesn't change. `scripts/load/team-chat.mjs`
fills the LOCAL database (it refuses any other) with one company of 1,000 people and 50 of 40, 1.15 million messages over a year, and a group of
1,000 with answers, names, reactions and files. Measured on a shared 4-core machine: compare before with after; it isn't Supabase's speed.

**What was slow, and what changed**

- **The morning brief's alerts** took 6 to 10 seconds for each 100 people, so at this size the job could never finish. Now 0.4 s: each site's rota is read
  once (`private.brief_shift_days`), and devices are looked up once a company (`private.phone_alert_claim_briefs`).
- **Every chat read** spent more time planning than reading. `chat_company_state`, `chat_people`, `chat_names` and `chat_group_places` now keep their
  plans. The list went from 18 to about 11 ms, 100 messages of the group of 1,000 from 38 to 19 (a manager, who sees who reacted, 124 to about 65).
- **Live signals go only to people whose app is open.** `private.chat_people_here` holds when each login last read its chat list, to the nearest 5
  minutes, for a day. Open screens read it every 2 minutes, so 10 minutes without means closed. It is shown to nobody: no function returns it, no export holds it.
  Whoever opens chat reads everything, with or without a row. Someone taken out of a chat, or who lost chat, is told whatever it says.
- **Fewer reads for a message to a big group.** The open chat reads the new message alone; in a group of over 100 people, its people come with the
  2-minute reading. For groups the app fills, the list and the menu's number are read a random moment later, at most once in 10 seconds, so they can be 15
  seconds late (accepted by the coordinator, 23 Dec 2026).

**Jobs at a year's volume.** Every minute, groups: up to 0.3 s for 20 companies after an hourly ask. Alerts for a message to 1,000: under 0.1 s for each 100 people. The brief's
alerts: 0.4 s a round, 6 s for the last 2,232 of them. Hourly files: 3 ms with nothing due. Nightly 12 months: 0.1 s for an ordinary night, 3.8 s for 50,000 messages at once. Over 200 ms
stay the brief's round (mostly working out who works today, once for each company in each round) and the daily tidying of phone alerts (0.2 s); both are left as they are.

**One message to the group of 1,000, 20 a minute, one in five open screens looking at it**

| Chat open | Database processor a message, before and after | Until those looking had it, middle and slowest 5%, before and after |
|---|---|---|
| 100 | 3.4 s, 0.75 s | 1.1 and 2.7 s; 0.6 and 1.0 s |
| 300 | 9.7 s, 1.9 s | 4.8 and 5.9 s; 0.5 and 1.0 s |
| 960 | 31.2 s, 6.0 s | 51 and 67 s; 0.6 to 0.8 and 1.0 to 4.9 s (two runs) |

About half a second of each is the time the test gives the signal itself. What that means for a real database: docs/OPERATIONS.md "How many people one
database carries".

**Known and accepted:** a removal, or an edit, can take up to 2 minutes to reach an open screen at worst: when its signal is held back by the day's limits or the
10-second pace, the screen's own 2-minute reading brings it. Someone who opens chat in the same few milliseconds as a message is saved can miss its signal. The channel reads everything once it
has joined, and again every 2 minutes.

## Risks

- **People share private things in chat.** The app warns before a message that looks like a BVN, NIN or account number is sent, and chat text
  never goes into logs, emails or Lira.
- **iPhones:** phone alerts work only after the person adds the app to their home screen and allows alerts. Android is simpler. The worker app
  shows the steps.
- **Leavers:** access ends with their employment, at once.
- **Bullying or abuse:** report, block and a recorded review by HR.
- **WhatsApp habit:** people already use it. Chat earns its place only if it does what WhatsApp can't: groups that follow the rota and staff
  list, and work conversations the company keeps when someone leaves.

## Done when

1. A message appears on another phone within 2 seconds on a normal connection.
2. A person removed from a chat, or whose employment ended, can read nothing new from that moment, tested with their screen still open.
3. Someone from another company can never see that a chat exists.
4. A message written with no signal is sent once, not twice, when the phone reconnects.

**Where each stands (23 Dec 2026, local tests only: nothing here has run on real phones or on Supabase's live service at size)**

1. 24 messages between a manager's browser and the phone app took 0.24 to 0.87 s from pressing send. With 300 people looking on and 20 messages a minute to 1,000,
   about 1 s in the load test. **Not proven:** a real phone on mobile data. For a group the app fills, the list (not the open chat) can be 15 seconds late.
2. Taken out, chat switched off and employment ended are each tested with the chat open in a browser: the words go by themselves within 10 seconds, and any new read is
   refused at once (`tests/e2e/team-chat.spec.ts`, `team-chat-safety.spec.ts`; `tests/rls/team-chat*.test.ts`). **Not proven:** a phone asleep at that moment, which closes it when it wakes.
3. Another company's chat, message, file, signal and report give the same refusal as one that isn't there (`tests/rls/team-chat*.test.ts`, `chat-files.test.ts`).
4. Tested with the network cut, the app closed and opened, and the same message sent twice (`tests/e2e/team-chat-offline.spec.ts`). **Not proven:** iPhones, which may clear
   what an app keeps, and weak signal rather than none.

**Still to do before the first live customer:** two real phones, an Android and an iPhone, on slow mobile data: send, receive, alerts with the app closed, a message
written with no network, and being taken out with the chat open. And the lawyer's words for the notice.

Sources: [Realtime pricing](https://supabase.com/docs/guides/realtime/pricing),
[how messages are counted](https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages),
[Realtime authorization](https://supabase.com/docs/guides/realtime/authorization),
[web push on iPhone](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

## What ML.1 built

23 Dec 2026, on `slice/ml-1-morning-brief`, migration `20270108120000_morning_brief.sql`. Owner, 23 Dec 2026: "Also add a feature that Lira
sends a morning brief to people in the morning".

- **What it is.** Each morning Lira tells a person what their day looks like, in the app: a card on Home ("Good morning, Ada."), and a page
  of about 6 lines, each a link to the screen it came from (`/app/brief`, `/m/brief`). Where Chat is on it is also the first line of the chat list.
- **No AI.** Fixed sentences over facts the app already counts (`src/lib/brief.ts`). Nothing goes to the AI service, it costs nothing to run and it
  uses no Lira questions. The page says so.
- **Worked out when it is opened, not sent the night before.** "In the morning" is a time: from the company's hour, on that person's working
  days, their brief is ready until the day ends. There is no job to fail, no second copy of people's facts, and it is never out of date. The
  one thing kept is whether a person stopped theirs and the last day they opened or dismissed one
  (`private.morning_brief_people`, one row a person, readable by nobody signed in and not by the secret key).
- **Managers.** Home's own "Needs you today" rows in Home's own words, late people and no-shows now, open shifts, who is on leave (first two by name,
  never why), the last safe day for bank details within 3 days, certificates to renew in the morning email's words, and their own shift when
  their login is linked. Each part only for someone whose screen for it opens. On the last working day before days off, open shifts cover those days.
- **The phone app.** Today's shift and the next one (with its day when tomorrow is free), a supervisor's days and leave to decide, own days
  rejected or waiting, leave decided since their last brief, tasks, pay day within 3 days, unread notices. No pay, address or manager's words.
- **Working days** (`private.brief_working_days`), from the answers other slices already give: never on approved leave, planned shift or not; a
  day with a published shift, counted on the day it starts, so a night shift that ends this morning is yesterday's; no other day for someone
  who clocks in (12.9) and has shifts within 14 days either side; for anyone else their usual days or the company's week, not a holiday.
- **A failed or slow read.** Home's card holds no count. On the page every part has 5 seconds; one that fails or is late is named ("Couldn't
  check rota just now"), and "All clear" needs every one of Home's reads to have worked.
- **Switches.** Settings, Company, Morning brief (owner only, on screen only, audited). Each person stops their own on its page, linked from Your
  account and Me. AP.4's Lira pause and any hold on the company stop everyone's; worker Lira's pause stops the phone app's.

**For phone alerts:** "What ML.2 built" below.

**Defaults taken under the owner's delegation, 23 Dec 2026** (say if any is wrong):

1. No AI writes it. So the company's own Lira switch doesn't matter to it, nor does worker Lira's privacy gate.
2. Off until an owner turns it on. 07:00, or any half hour from 05:00 to 11:00.
3. On all plans, with or without Chat. A read-only company keeps it: it changes nothing.
4. Managers see the first two names of people on leave; Home gives counts only. Everyone who sees a name sees it on Leave or My team already.
5. Opening or dismissing one writes no activity log entry, as with read marks in chat: it would tell an owner who looked and when. Stopping and
   starting do, and the switch says so.
6. The morning email stays as it was, and the two use the same words for the same facts. Home's brief can also have what the email can't
   count (payroll due, overdue invoices, ready to bill).
7. Someone whose rota for a day isn't published yet, with shifts around it, gets no brief that day.
8. The pay day is said only to someone paid through Metalira in that cycle, as "Planned for", with nothing about the run.
9. On the phone app with no network the brief doesn't open: signed-in pages are never kept on the phone.

**Security review** of a446200, 23 Dec 2026 (no High, 2 Medium, 7 Low), all fixed in the same slice:

- **M1.** Someone on the phone app can stop their brief (the activity log entry was refused, and the stop with it).
- **M2.** Who is on leave: without the Leave pages, one's own team only, and no line without a team. `private.leave_request_list` itself gave
  the whole company's leave to an owner, admin, HR or operations role whose Leave is hidden; it now gives such a role its own reportees, as
  a line manager's.
- **L1 to L7.** "All clear" only with no other line and nothing failed; a pay day or holiday that can't be read says so; no open-shifts line at
  an office one only fills for one's own team; what a tab remembers as read is by person and goes on signing out; stopping from a tab on
  another company is refused by 13.15's check, already in place; the chats don't wait for Lira's line; the switch, Help and the data
  copies say what the activity log shows. A read that passes its 5 seconds is left to finish by itself: the shared loaders take no stop signal.
- The morning email's leave count for a role with Leave hidden, higher than My team's list at first, is put right with the rest of that rule in
  docs/ROLES.md "Roles that hide Leave".

**For the lawyer** (added to `docs/legal/README.md`): the last day a person opened their brief, and that Lira's name is on something no AI wrote.

**How to check on the preview.** As the owner, Settings, Company, Morning brief, Managers only. On a working day after the hour, Home has Lira's
card; read it, go back, and it is gone. Turn on Everyone and open the phone app as someone with a shift today.

## What ML.2 built

23 Dec 2026, on `slice/ml-2-brief-alerts`, migration `20270108130000_brief_alerts.sql`. It joins ML.1's brief and 14.5's phone alerts, under the
owner's words for both.

- **What a person gets.** "Your morning brief is ready", with the company's name for someone in more than one. Never what is in it. Pressing it
  opens the brief, and reading the brief takes the alert off the lock screen.
- **When.** Once a day in each company, at the later of the brief's time and the start of their hours: 30 minutes before a shift for a worker, their own
  chosen hours for a manager. Not to someone who already opened, dismissed or stopped theirs, on a day they don't work, or while the brief is off,
  paused or the company is on hold.
- **Their own tick.** It follows phone alerts being on. "Tell me when my morning brief is ready" beside "Show names" leaves it out; it shows only to someone
  who has a brief. Phone alerts are now offered to someone with a brief and no Chat too, and the brief's page links to them.
- **The job.** `/api/cron/brief-alerts`, every 30 minutes (Vercel Pro), secret-checked and recorded on the system health page as the others.
  So an alert can come up to 30 minutes after its time.
- **Whose brief is ready** is one rule, `private.briefs_ready_on`, for one company and day, that only the app's own functions may ask. ML.1's
  `morning_briefs_ready` is dropped: it named each person once, at the brief's time, and would have missed someone whose shift starts in the
  evening. The job asks who is due now and hasn't been told today.
- **Never twice.** The claim and the note that they were told are one statement. A send that was asked and never answered, or a gateway's that gave
  up, counts as sent; one that never reached the push service (no address, refused, not connected in time) didn't. Only someone nothing
  reached is asked for again, at the next run. The exception is Urgent: what got no answer, never got there or was skipped is
  tried once more at the end of the run if there is time, under the same tag, so at worst the phone rings twice. Each run has its own connections.
- **Fair, and it stops.** First the companies where the fewest have been told today, one person from each in turn, 100 at a time, for 48 seconds
  at most; no send begins in the last second. A push service that doesn't answer or connect 10 times in a run isn't asked again in that run, so it can't
  take the others' time. A device whose key nothing can be encrypted for is refused when it is saved, and deleted if one is found.
- **Turning off.** Someone with a device that has alerts on can always turn it off, also when they have neither Chat nor a brief any more.

**Follow-up.** The claim is one statement over all companies, so an error or a timeout in one company's data stops that run's alerts for all of
them. The job's record shows the run as failed. It can wait until there are many customers.

**Defaults taken under the owner's delegation, 23 Dec 2026** (say if any is wrong):

1. The tick is on at first: someone who turned phone alerts on asked to be told things.
2. The company's name is in the alert only for someone in more than one company, as in 14.5.
3. A night worker is told 30 minutes before the shift, in the evening, though the brief was ready in the morning.

**How to check on the preview.** With 14.5's key set and the brief on for everyone at 05:00, turn phone alerts on as someone who works today, inside
their hours, and don't open the brief. Vercel runs jobs on production only, so on a preview ask the coordinator to call the job; on production
the alert comes within 30 minutes.
