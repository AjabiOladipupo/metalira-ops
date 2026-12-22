# Phase 14: team chat

**Status: approved (owner, 22 Dec 2026: "Yes to all your suggestions, build and merge").** All 11 decisions below take the recommended
answer, the rule 8 change for phone alerts included (CLAUDE.md is changed in slice 14.5). Each slice merges once CI is green and its security
review is addressed. The lawyer's questions stay open and are answered before a live customer uses chat. The approval covers no new paid
service: Supabase Pro stays the owner's step at launch.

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

Sources: [Realtime pricing](https://supabase.com/docs/guides/realtime/pricing),
[how messages are counted](https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages),
[Realtime authorization](https://supabase.com/docs/guides/realtime/authorization),
[web push on iPhone](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
