# Project state and owner decisions (handover, 3 Dec 2026)

This file carries the owner's standing decisions and the current build state into any Claude Code session,
including cloud sessions on claude.ai/code. It replaces the machine-local notes Claude kept until 3 Dec 2026.
The repo is PUBLIC: never add emails, logins, account or project IDs, keys or real personal data here.
Keep it up to date: when the owner decides something durable, add it here in the same PR as the work.

## How to work with the owner

- **Merge approval is explicit.** Before building a phase, get the owner's own words approving merges for it.
  A general "go ahead" is not merge approval. Merge a PR only when CI (check, rls, e2e) is green on a head
  that contains current `main`, and the money/security reviews are addressed. Merge one PR at a time; the
  others merge `origin/main` back in.
- **Standing merge approvals:** all Phase 6 work; all Lira work; all Freelancer pack work. Merging during the
  pilot payroll week (14–17 Dec 2026) is allowed. Safeguard: on the day pilot payroll is approved and released,
  hold any PR that changes payroll code until the run is done.
- **Branches:** delete fully merged branches (local and GitHub) without asking, only if
  `git log origin/main..<branch>` is empty and no worktree or agent uses it. Use `git push origin --delete`;
  do not pass `--delete-branch` to `gh pr merge`.
- **Speed:** start a dependent slice from its dependency's PR branch, then merge `main` back in after the
  dependency merges. Run slices in parallel worktrees; tell agents to commit and push at least hourly.
- **Never:** read `.env*` files (the owner edits them); `supabase db push --linked`; force-push or rebase;
  paste keys into chat; put secret keys outside `src/server/` or behind `NEXT_PUBLIC_`; weaken or skip tests;
  invent Nigerian tax or legal rules; upload a bank file to a real bank; work around a permission denial.
- **Legal and practice rules:** when a rule depends on Nigerian law or practice, research and build the
  three best-fit options as editable presets with sources in `docs/RULES_NIGERIA.md`, mark "confirm with an
  adviser", and let the owner drop two after testing.
- **Wording:** say "customer company", not "tenant". Explain payments in plain language with examples.
- **CI:** check, rls and e2e run on every PR push and on `main` (repo is public, Actions minutes are free).
  Vercel previews build only for commits whose message contains `[preview]`. Docker is often unavailable
  locally; agents run short targeted DB checks and leave the full rls/e2e suites to CI. A shared lock folder
  `../metalira-ops-wt/.supabase-lock` guards the local Supabase stack when several agents share a machine.
- **Migrations:** Phase 6 migrations are numbered `20261127*` but landed after `20261201*` ones, so a
  production push needs `supabase db push --include-all` (the owner runs production pushes, never Claude).

## Product decisions (standing)

- **Payments model:** customer companies connect only their own business bank account. Clients pay by
  transfer, collections are matched from uploaded statements, payroll is a bank file the company uploads.
  Monnify is only for Metalira's own subscriptions (Phase 9). Do not propose per-client virtual accounts,
  checkout links on invoices, bulk payouts or "connect your own payment provider".
- **Illustrations and marketing:** original black-ink Open Peeps-style SVG scenes in empty states and
  onboarding (slot table in `docs/DESIGN_SYSTEM.md`). Landing at `/` and role pages under `/for/*`.
  Never show prices or payment-provider names on marketing pages.
- **Native app:** shelved (21 Nov 2026). The PWA stays. Don't propose native work unless the owner raises it.
- **Mark paid outside the file** (payroll, date only): one person, no second approver.
- **Client invoice emails:** no company verification before sending for now; keep the "Metalira doesn't
  verify bank details" line; add verification with Phase 9 subscriptions.
- **Moniepoint statements:** charges are split into separate "bank charge" lines (6.4c). Real statements are
  never committed; use generated fake fixtures only.
- **Later, not now:** POS-platform integration for cash and card payments. Phase 7 (Revenue Layer) must give
  Lira business analysis of the company (margins, trends, which clients and sites make or lose money).

## Lira (in-app AI agent)

Design: tools wrap existing server actions and run as the signed-in user (RLS, Zod, `mutate()`, audit),
never the secret key. Reads are instant; every write is a confirmation card the person clicks. Lira is never
the second approver, never releases payroll or moves money, sees masked or aggregate data only, is off by
default (owner turns it on in Settings > Company > Lira), and audit rows are marked `lira`. Model via an
OpenAI-compatible endpoint (OpenRouter, no-training, zero data retention); keys live in Vercel only.

- Stage 1 (read-only answers, floating movable avatar) is live.
- Stage 2 approved decisions: 1–6 (CSV onboarding with the file kept server-side; bulk mapping; roster copy
  and publish; invoice drafts; worker invites for guard/cleaner/supervisor only; payroll prepare and submit)
  and 7–11, 14–18, 20–23, 25, 27–29, 33–38, 40, 42, plus tool filtering by enabled modules. Details and the
  slice plan (L2.1–L2.9) are in `docs/LIRA.md`. Not approved now: 12, 13, 19, 24, 26, 30–32, 39, 41, 43–47.

## Freelancer pack (services companies)

Plan in `docs/FREELANCER_PACK.md`. Owner answers (2 Dec 2026):
- Solo bank-account change: owner only, when no other owner or finance user exists; fresh password sign-in;
  7-day hold; emailed cancel link that works signed out and signs that user out everywhere; a second approver
  joining mid-hold sends it back to normal two-person approval; warn (not block) on unpaid invoices; support
  not notified; Lira never involved. Needs the owner's approval of the proposed CLAUDE.md rule 10 wording
  (in `docs/FREELANCER_PACK.md`, "Proposed CLAUDE.md rule 10 wording"; the owner wants to see it before
  CLAUDE.md changes). 3 Dec 2026: yes to a reminder email about 24 hours before the 7-day hold ends, with
  the cancel link, sent once per hold.
- Jobs without a site: a hidden "No fixed site" placeholder per client of a services company.
- Quotes: with a client online "Accept" link now (public page, security review).
- Deposits / billing in advance for services companies: blocked until the accountant answers the deposit
  questions in `docs/FREELANCER_PACK.md`.
- Consultancy WHT default: 5% (matches the accountant), editable per line.

## Simulation pilot

Closed simulated pilot company, 30 Nov–13 Dec 2026, payroll run prepared 14 Dec and paid 17 Dec.
All personal data is fake. 8 real participants; 12 guards/cleaners are dummy profiles clocked in by two
supervisors through crew clock-in. Two client sites share the name "Apapa Warehouse 1" (one per client).

## Where work stands (3 Dec 2026)

Phase 6 (invoicing and collections): every build slice is merged; only 6.10 is left. All agents were
PAUSED by the owner on 3 Dec. Each branch is pushed. Resume only when the owner says so: check out the
branch, merge `origin/main`, then carry on from the notes below.

| Slice | Branch | Done | What's left |
|---|---|---|---|
| 6.10 Fix-ups and Phase 6 sign-off | `slice/6-10-signoff` | ~10% | Findings are in the WIP commit message (empty commit). Write migration `20261203100000_phase_6_fixups.sql` and fixes: worked+OT ≤ 1440; `no_minutes` held-out reason in `priceWork`; payment terms in the draft hash; rate-card min date from `rate_card_earliest_start`; `rate_cards_guard` ENABLE ALWAYS; Head office pin callout; Lira e2e as a real worker; receipts lows (Cancelled mark, hide receipt rows from ops managers, replacement wording, friendly >50-invoice refusal); ageing reads cap at 1,000 rows (`max_rows`), page them; whole-naira tile note; refuse reversing an allocation a WHT credit note covers; 6.4c totals note; `record_punch` office date; `--include-all` doc note; phase check and sign-off section. Ask the owner whether the statement-of-account PDF and VAT report are in scope (recommend carry forward). |
| FP.1 + FP.2: 5% WHT, jobs without a site | `slice/fp-1-2-no-site` (draft PR #116) | ~80% | Fix security M1: refuse a placeholder link unless the site's client is the contract's client (trigger + `record_job`), add RLS test; optional lows; confirm hand-edited `src/types/db.ts`; CI green; `[preview]`; mark ready. |
| FP.3: solo bank-account change | `slice/fp-3-solo-bank` | ~55% | Add the missing `confirmSoloCompanyBankSpec` import in the capability registry; fix security H1 (require a password sign-in under 5 minutes via JWT `amr`, block after a recent recovery), H2 (close the path 30 days after an owner/finance user is removed or demoted; tell them), H3 (scrub `/bank-change/cancel/…` in Sentry); Mediums (token tied to its hold, rate-limit re-auth, deleted sessions lose access at once, `clock_timestamp()` + account lock in `post_invoice`, tests). Ask the owner about the 24-hour reminder email (recommended yes) and the rule 10 wording. Re-run both reviewers. |
| L2.1: Lira tools by enabled modules | `slice/lira-2-1-tools` | ~80% | Run `pnpm lint` and full `pnpm test` (one ask-spec test times out locally); open the PR noting "what came in this month" gives totals only; CI. |
| L2.2: Lira confirmation cards | `slice/lira-2-2-cards` | ~60% | Run typecheck (use `NODE_OPTIONS=--max-old-space-size=8192` if it runs out of memory), lint, tests; eval harness propose tools and fixtures; docs on the card arm token; security and money reviews; PR; CI. |

Open accountant questions (recorded in `docs/PHASE_6.md` and `docs/FREELANCER_PACK.md`): three credit-note
items from 6.7, and five deposit questions for FP.5.
