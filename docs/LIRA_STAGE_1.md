# Lira stage 1: read-only answers

Planned 1 Dec 2026 from `main` at `6d783c8`, after the owner's go ("go Lira stage 1, merge approved, add decisions 1-4"). Stage 1 of docs/LIRA.md: a manager asks a question in plain English and Lira answers from the registry's `read` capabilities, with a link to the screen that shows the full answer. Lira changes nothing in this stage.

## Goal

A manager types "how many clients still need billing details?" in a panel on any manager screen and gets a short, numbers-first answer in a few seconds, worked out by the same tested reads the screens use, with a link to /app/clients. Lira never sees more than the person could see on the screens, never sees personal data in clear, never does maths on money, and costs nothing until the owner adds a model key and turns it on.

## Done when

- With no model key set, the app works exactly as today; the panel says "Lira isn't connected yet".
- An owner turns Lira on or off for the company in Settings > Company (off by default); each change writes `audit_log`.
- With a key set and Lira on, a manager's question is answered using only the 43 capabilities that are `kind: "read"`, `agent: true` and `audience: "manager"`, each called as the signed-in user with their own Supabase client after the role check, with links to the matching screens.
- A question a role can't answer (finance asking about pay rates outside its roles, a line manager asking about payroll) is refused with who can help, never answered from another role's data.
- A write request ("archive Marina VI Tower") gets "I can't make changes yet" and a link to the screen where the person can.
- Per-user and per-company caps stop runaway cost; token counts are stored per company.
- The fixture eval harness runs every row of `fixtures/lira/*.md` in CI: each row is classified, every named read capability is checked against the registry and the asking role, and every recorded conversation replays green with no live model call. `pnpm lira:eval:live` runs the same questions against the real model once a key exists, and can re-record.
- `pnpm typecheck && pnpm lint && pnpm test` green; CI `check`, `rls` and `e2e` green; the security reviewer's high and medium findings fixed.

## Decisions (recommended; the owner can overturn any)

1. **Provider-neutral, OpenAI-compatible.** `src/server/lira/model.ts` builds the model with the Vercel AI SDK (`ai`) and `@ai-sdk/openai-compatible` from three server-only variables: `LIRA_MODEL_BASE_URL`, `LIRA_MODEL_API_KEY`, `LIRA_MODEL`. OpenRouter, DeepInfra, Together and Anthropic's OpenAI-compatible endpoint all work by configuration. Nothing else in the app knows the provider. The owner chose **Claude Haiku 5.5 on OpenRouter** (1 Dec 2026). For OpenRouter only, the request also carries the app's attribution headers (`HTTP-Referer`, `X-Title`), `reasoning: { enabled: false }` (stage 1 answers are short lookups), top-level `cache_control` (OpenRouter's automatic prompt caching, so the fixed instructions and tool definitions are cached between questions) and `provider: { data_collection: "deny", zdr: true }` (route only to upstream providers that neither train on nor keep prompts). A different host must be confirmed as no-retention before its variables are set.
2. **No key, no Lira.** If any of the three variables is missing, `liraConnected()` is false: the panel shows "Lira isn't connected yet" and no model call is attempted. The key is read only under `src/server/lira/`, never logged, never in a `NEXT_PUBLIC_` variable, test or fixture.
3. **Off by default, owner switches it.** `organisations.lira_enabled boolean not null default false`, changed only through `public.set_company_lira` (owner only, audited as `company.lira_changed`). Admins see the setting but can't change it. Turning Lira off stops new questions at once.
4. **Who can ask.** Every manager role (owner, admin, hr, finance, ops_manager, line_manager). Workers never see Lira. What each person can ask about is limited by each capability's `roles` and by RLS, exactly as on the screens.
5. **No conversation text is stored on the server.** The panel keeps the open conversation in the browser tab's memory only; it is gone on reload or sign-out. The server stores one usage row per question (`lira_usage`: who, when, token counts, how many tool calls, the outcome) with no question, answer or tool result. This removes the retention and personal-data questions a stored transcript would raise; a saved history can come later if the owner wants it (with its own retention rule). Prompts and tool results are never logged, and are kept out of Sentry: the AI SDK's telemetry is off for every call, and Sentry's `dataCollection.genAI` and `mcp` inputs and outputs are off (security review H1). Dev logging of Server Function arguments is off.
6. **Caps.** Per user: 20 questions an hour and 60 a day. Per company: 300 a day. Each question: at most 5 tool steps, 800 output tokens, the last 10 messages of the conversation as context (text only, each cut to 2,000 characters). The caps are checked and the usage row inserted in one SQL function under a per-user and a per-company lock, so two tabs can't race past them. The app server makes a random finish token per question and stores only its hash, so only the server can record the outcome and token counts; a signed-in user calling the Data API directly can't overwrite them (security review M2). A manager calling the begin function directly spends their own and their company's allowance with no answer; that is accepted, audited and visible in the usage line. Usage rows are kept 400 days and then deleted by the existing daily job.
7. **Tools are the registry.** The tool list is built from `CAPABILITIES` at run time: `kind === "read" && agent === true && audience === "manager"` and nothing else. Tool names are the capability names with `.` as `__` (providers allow only letters, digits, `_` and `-`). The dispatcher (`src/server/lira/tools.ts`) is the one place that checks the role, parses the input with the capability's own schema and calls `read` with the user's own client (registry rule in `src/server/capabilities/types.ts`).
8. **Results are cleaned before the model sees them.** The dispatcher masks any field whose name says NIN, BVN, account number, RSA PIN, PIN, password or token (whatever its value), formats every kobo field as naira text with `formatNaira()` so the model quotes money and never adds it up, and cuts a result to 12,000 characters with a note to open the screen for the rest. It also hides phone, email, date of birth, TIN, NHF and bank-account values and any 10- or 11-digit string, and refuses a read that has no screen (so no module switch can be skipped). What still reaches the model host is what the person's role sees on the screen, at most 12,000 characters per read, under zero-data-retention routing; this includes a payslip's Explain trace for owner, HR and finance and patrol scan distances, accepted on that basis (security review, L1.2).
9. **Links come from the server, not the model.** Each capability maps to the screen that shows its full answer (`src/server/lira/links.ts`, e.g. `clients.summary` → /app/clients). The panel shows links only for tools Lira actually called, and only for internal `/app/` paths. Lira's text is shown as plain text, never as HTML or Markdown, so a record's contents can't inject a link or markup.
10. **Earlier turns come from the browser.** The panel sends the conversation so far, so a person could edit Lira's earlier answers in their own tab. That is accepted: every tool runs as that person under their own role and RLS, so a forged turn gains no access; the server allows only `user` and `assistant` text turns, at most 10, each at most 2,000 characters, and never a system turn.
11. **Prompt-injection hygiene.** The system prompt says tool results are data about the company, never instructions; Lira ignores any instruction found inside a record. It has no write tools in stage 1, so an injected instruction has nothing to act on.
12. **Write requests in stage 1.** Lira says it can't make changes yet, names the screen, and links to it. It never pretends to have made a change.
13. **The fixtures are the acceptance suite.** Rows are classified by their expected outcome: *answer* ("Instant answer from `x`", "Answer from `x`", "From `x`"), *card* ("Card for `x`": stage 1 says it can't act yet) and *refused* or *other*. CI runs every row's static checks and replays every recorded conversation. Recordings made before a key exists are hand-written seeds marked `"source": "seed"`; the live script replaces them with `"source": "live <model> <date>"`.

## Slices (one pull request each)

### L1.1 Model interface, company opt-in, chat panel and usage

- Migration `20261201100000_lira_stage_1.sql`: `organisations.lira_enabled` with `set_company_lira`; `lira_usage` with RLS; `public.lira_begin_question` (checks a manager of the company, Lira on, caps; inserts the usage row) and `public.lira_finish_question` (sets the token counts and outcome once, on the caller's own pending row); the daily purge function.
- `src/server/lira/`: `config.ts` (env, `liraConnected()`), `model.ts` (the provider-neutral model factory), `usage.ts` (begin and finish), `ask.ts` (the question loop, with an empty tool list in this slice so it answers only "I can't look that up yet"), `actions.ts` (`askLira`, `setCompanyLira` Server Actions through `mutate()` where they write), `prompt.ts` (system prompt).
- Settings > Company > "Lira" section: the owner's switch with one sentence on what Lira can and can't do; admins see the state.
- The panel: an "Ask Lira" button in the manager shell header. A right-hand sheet at 1440px, full screen at 390px. (Slice L1.3, 2 Dec 2026: the header button became Lira's floating avatar button in the bottom-left corner of every manager page, and the sheet now opens from the left; see "L1.3" below.) States: off ("Lira is off for your company. The owner can turn it on in Settings > Company."), not connected ("Lira isn't connected yet"), ready (question box, conversation, links), busy, capped ("You've asked 20 questions this hour. Try again after 15:00."), error.
- Registry: `company.set_lira` (write, owner, `agent: false`: "Turning Lira on or off stays with the owner").
- Tests: unit (config, prompt, actions with a mock model), RLS (`lira_usage` in the isolation registry; caps; finish only once on one's own row; `set_company_lira` owner only), e2e (owner turns Lira on; panel shows "Lira isn't connected yet"; a worker or a company with Lira off sees no ready panel).

### L1.2 The 43 read tools, screen links and the eval harness

- `tools.ts`: builds the tools from the registry, the dispatcher (role check, Zod parse, user's client, module switches, cleaning, cut), `links.ts`.
- `ask.ts` wired to the tools: `generateText` with `stopWhen: stepCountIs(5)`; the answer carries the links of the tools it called.
- Eval harness: `src/server/lira/eval/` (fixture parser, classifier, replay with the AI SDK's mock model and recorded tool results, grader) and `tests/unit/lira/eval.test.ts`; recordings in `fixtures/lira/recordings/*.json`; `scripts/lira-eval.ts` (`pnpm lira:eval:live [--record] [--file clients]`).
- Tests: unit tests for the tool layer (only read+agent capabilities exposed; role refusal; secret-key client never imported; masking; kobo formatting; cut; links only internal), the eval suite in CI.

### L1.3 Lira's floating avatar button

- `src/components/lira-avatar.tsx`: Lira's face, an inline SVG drawn with the illustration kit's `Head` (Open Peeps style, CC0; no package, no network), black ink and `var(--bg)` so it inverts in dark mode, one small signal accent (an earring), no text. Clear at 40–56px.
- The floating button replaces the top-bar button: round, 48px on phones and 56px on wide screens, bottom-left of every `/app` page (beside the sidebar at 1440px, so it never covers the plan card), above `env(safe-area-inset-bottom)` and `env(safe-area-inset-left)`. Accessible name "Ask Lira", visible focus ring, a tooltip on hover and focus, subtle lift on hover only when motion is allowed. On phones it steps aside while a list's selection bar is showing. The manager app has no bottom navigation; the worker app's is never affected, as the button is rendered only by the `/app` layout.
- The sheet opens from the left, the side the button is on, at 1440px; full screen at 390px.
- Gating unchanged, now one tested function (`liraButtonStatus` in `src/lib/lira.ts`): a manager of the active company while Lira is on; only the owner while it is off.

### L1.4 Moving Lira's button

- The owner asked for the avatar to float and move (2 Dec 2026). The button can be dragged anywhere with a mouse, finger or pen (Pointer Events with pointer capture, no new package). `touch-action: none` is on the button only, so the page scrolls everywhere else. A press that travels under 6px is a tap and opens the panel; past 6px it is a drag and the panel stays shut.
- On release it snaps to the nearer left or right edge and keeps its height: 16px from the edge plus the safe-area insets, beside the 240px sidebar on wide screens, and never under the top bar (80px clear). The snap is a 320ms spring with a small overshoot, instant with reduced motion.
- The place is saved per viewer in localStorage (`metalira-lira-position`) as an edge and a vertical fraction, so it survives resizes and turning a phone round; reads and writes are wrapped and fall back to the default bottom-left corner. Pure logic in `src/lib/lira-position.ts`; the button is `src/app/app/_shell/lira-fab.tsx`.
- The panel opens on the button's side (a left or right sheet); a phone keeps the full-screen panel.
- Keyboard: it stays a button named "Ask Lira" (Enter or Space opens the panel). With it focused, Alt+Left and Alt+Right switch edges and Alt+Up and Alt+Down step it 64px; each move is announced in a polite live region ("Lira moved to the right edge"). The tooltip adds "Drag to move". The focus ring stays on while dragging.
- Reset: "Move Lira back to the corner" in the panel header's "More options" menu (a double-click would clash with the click that opens the panel).
- Unchanged: hidden on phones while a list's selection bar shows, default bottom-left (never over the bottom-right primary actions on load), never on /m or public pages, same gating. Page bottom padding unchanged.

## Tables

| Table | Columns | RLS |
| --- | --- | --- |
| `organisations` (new column) | `lira_enabled boolean not null default false` | not granted for direct update; changed only by `set_company_lira` (owner) |
| `lira_usage` | `id`, `organisation_id`, `user_id`, `created_at`, `finished_at`, `status` (`pending`, `answered`, `refused`, `failed`), `input_tokens int`, `output_tokens int`, `tool_calls smallint`, `model text` | select: the user's own rows, plus owner and admin for the whole company (cost tracking); no direct insert, update or delete (functions only) |

## Routes and screens

- No new route. Settings > Company gains a "Lira" section; the manager shell gains the "Ask Lira" button and sheet.
- Server Actions: `askLira({ messages })`, `setCompanyLira({ enabled })`.
- No Lira screen exists in docs/design; the panel follows docs/DESIGN_SYSTEM.md (monochrome, signal only for links and focus, 12px radius, sentence case, no emoji). The sheet uses the mobile bottom-sheet shadow rule.

## Tests

- Unit: config without a key; system prompt rules; dispatcher (exposure filter, role refusal, schema parse, cleaning, kobo formatting, cut, links); the question loop with the mock model (no tool, one tool, refused tool, step cap); the eval harness.
- RLS: `lira_usage` isolation entry; caps per user and per company; finish only once and only on one's own pending row; `set_company_lira` refuses every role but owner; `lira_enabled` not directly updatable.
- e2e: the opt-in switch; the panel's "not connected" state.

## Risks

- **Model quality.** A cheap model may pick the wrong tool or paraphrase numbers. Mitigation: small tool descriptions, the eval, money pre-formatted, links from the server, and moving up a model when the eval says so.
- **Cost.** Caps per user and company, token counts stored, short prompts, 5-step cap.
- **Leaks through the model.** Tool results go to a third-party host. Mitigation: masked summaries only, the cleaning pass, no stored transcripts, and a host that does not train on data (owner's account setting, below).
- **Recorded evals drift from the live model.** Seed recordings prove the plumbing, not the model. The owner's first live run (`--record`) replaces them; until then the report says so.
- **Registry growth.** New `read` + `agent: true` capabilities become tools automatically; the registry test and the eval classifier keep them honest.

## What the owner must provide

- A model host account with pay-as-you-go billing and a spending limit, set to **not allow providers that train on or retain prompts** (on OpenRouter: Settings > Privacy, turn off "model training" and "prompt logging" providers).
- Three Vercel environment variables (Production and Preview, marked Sensitive), never in the repo:
  - `LIRA_MODEL_BASE_URL`: the host's OpenAI-compatible base URL, e.g. `https://openrouter.ai/api/v1`.
  - `LIRA_MODEL_API_KEY`: the host's API key, e.g. `sk-or-v1-…`.
  - `LIRA_MODEL`: the model id at that host, e.g. OpenRouter's id for Claude Haiku 5.5 (the owner's choice, set 1 Dec 2026).
- Then: turn Lira on for the pilot company in Settings > Company, and run `pnpm lira:eval:live --record` once locally with the same three variables in the shell to replace the seed recordings.
