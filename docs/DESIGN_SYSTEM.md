# Design system: Metalira Ops

Monochrome with one signal colour. Calm, numeric, built for people who read tables all day and for workers on small Android screens.

## Colour tokens

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| bg | #FFFFFF | #0A0A0A | Page |
| surface | #F4F4F5 | #18181B | Cards, sidebar, table header |
| line | #E4E4E7 | #27272A | Borders, dividers |
| fg | #0A0A0A | #FAFAFA | Text |
| fg-muted | #52525B | #A1A1AA | Secondary text, labels |
| signal | #6D4CFF | #9B85FF | Links, focus rings, selected rows, the active nav item. Nothing else, but for the landing (Marketing pages, below). |

On dashboards only there is one more, `--loss` (#B42318 light, #F97066 dark; slice 13.4): the bar, point and amount of a loss, always with "▼" and a word or a minus sign. Emails and PDFs never use it.

Implement as CSS variables on `:root` and `.dark`, mapped into Tailwind and shadcn/ui theme keys.

Where `docs/design/brand/` and this file disagree, this file wins. Dark `fg` is #FAFAFA, not pure white (owner decision, 15 Nov 2026).

## Status

Status is a word plus a small dot, never colour alone and never red or green (a dashboard's loss is an amount, not a status: see Dashboards). Dot fill: solid fg = done/paid/approved; hollow ring = pending/draft; half-filled = partial; signal = needs your action. Words: Draft, Pending, Approved, Paid, Part paid, Overdue, Flagged.

## Type

- Headings: Space Grotesk 500/700. Body and UI: Inter 400/500/600. Numbers: tabular figures (`font-variant-numeric: tabular-nums`).
- Scale (px), matching the prototype screens (decided 15 Nov 2026): 12 label (Space Grotesk 500, caps, 0.06em tracking) · 13 caption · 14 body · 15 body-lg · 20 h3 · 25 h2 · 31 KPI value (Space Grotesk 700) · 34 h1 (Space Grotesk 700, −0.02em).
- Marketing pages have their own scale at weight 500, never used in the app: `type-hero` (38 to 72, the landing), `type-role` (36 to 66, `/for/*`) and `type-section` (30 to 46), in `src/app/(marketing)/marketing.css`.
- Line height 1.5 body, 1.1–1.2 headings.
- Implemented as `type-*` utilities in `src/app/globals.css` (`type-h1`, `type-kpi`, `type-label`, …).

## Shape and spacing

- Radius: 12px everywhere a person sees an edge: buttons, inputs, selects, form fields, cards, sheets, dialogs and menus (`rounded-lg` / `rounded-xl`, owner decision, 19 Nov 2026). 8 only for rows inside a menu and sidebar nav links; 4 for small chips. Never mix two radii on one control.
- Spacing on a 4px grid; page gutter 16 on mobile, 24 on desktop.
- Borders 1px `line`. Soft shadows on cards, panels, tables, dialogs, menus and sheets (`--shadow-card`, `--shadow-soft`, `--shadow-float` in `src/app/effects.css`; owner, 16 Dec 2026, LP.2). Never hard or coloured shadows.

## Icons and logo

- Lucide, stroke 1.75, 16px in tables, 20px in nav.
- Logo: the dot-roster mark (a 3×3 grid of dots with some filled, like a roster) beside the wordmark "Metalira Ops" in Space Grotesk.

## Components

KPI tile (label, value, delta in words), data table (money right-aligned, sticky header, row select uses signal), page header (title, one line of context, primary action on the right), empty state (one sentence plus one action), status chip, mobile bottom nav for the worker PWA (Home, Clock, Leave, Payslips, Me), big clock-in button (full width, 56px tall).

- **`MoreFields`** (slice 13.6): fields most people leave alone, closed under "More: …" that says what they are set to. Pass `open` when one is filled in or refused, and `attempt` (the action's answer) so a second refusal opens it again. The fields must stay in the form.
- **Checklists on Home**: `<details name="home-checklist">`, so one is open at a time; a closed one shows its name and progress.

## Dashboards

The owner's format (22 Dec 2026, mock-ups in `docs/design/dashboards/`), first built for the Money overview (slice 13.4). Parts in `src/components/dashboard/`, arithmetic in `src/lib/charts.ts`; no chart library.

Order on the page: title, one sentence with the answer (`PageHeader`'s description), filter bar, number cards, two charts, the full table. On a phone the same order, stacked.

- **`FilterBar`** (client): each filter is a pill that opens a menu of links the server worked out, so the state is in the address. A pill is filled with ink while it narrows the page (the month always is). At 390px the first two filters stay in view (`short` gives the month in fewer letters) and the others, with `extra` such as Previous and Next month, open from "Filters", which counts the ones that are on. Filters that aren't pills go in `more` (the form, and how many are on): the same "Filters" button opens them on a phone, and "More filters" on a wider screen. Never a second filter button beside the bar.
- **`NumberCards`**: up to four `KpiTile`s. The first is filled with ink (`variant="ink"`), the others are `plain`; labels in sentence case. Figures are exact, in one size across the row, and shrink to stay on one line.
- **`ChartCard`**: title, what is measured, the chart, and "Show as a table" with the exact figures. `notShown` replaces both when the reader may see no amount in it.
- **`LineChart`**: ink line, one scale that always holds ₦0. A loss is a red "▼", an estimate a hollow ring (or "▽") with a key (`estimateNote` says why), a hidden month a gap that says "Not shown". Exact value on hover, focus or tap.
- **`BarChart`**: one zero line, gains right in ink, losses left in `loss` with "▼ Losing ₦x". Pass rows through `pickBars` (8 at most, losses never left out for space, hidden rows last by name). It keeps free only the room its amounts need, so the bars fill the panel.
- **`PairChart`**: two amounts a row on one scale, such as budget and spend: an outlined bar and an ink bar, a key above, exact amounts beside the bars. An overrun is said in words with "▼", never by colour alone. The table view has both columns.
- **Counts**: the line and bar charts also draw whole numbers. Give rows `count` instead of `kobo`, and the chart a `noun` (`{ one: "person", many: "people" }`); null still means "Not shown". A line of more than 7 points names only some of them; with more than 12 they leave the tab order, and "Show as a table" has them all.
- **`DetailTable`**: the full table on a desktop and the same rows as a list on a phone. `columns` as for `DataTable`; `item` gives the list's name, main figure and the rest in words.
- **`PageTabs`**: tabs inside a page, daily work first, "Set up" second.
- **Money**: kobo stays `bigint`; `chartPercent` gives a position and nothing else. `formatNairaShort` ("₦10.1m") is for sentences, notes and chart labels; cards, tables and hover values are exact.
- **Estimates**: never state a result as final while part of it is missing. Each figure carries its own "Estimate", also when the result it feeds isn't shown; a part with nothing in it yet says "None yet", not ₦0.00; and what a filter leaves out is said for the chosen month and for the trend.
- **Hidden figures**: scales, order and totals are worked out from shown amounts only, so nothing's place or length gives a hidden one away.

## Voice

- Sentence case everywhere. Numbers first: "₦642,312.50 due from Coastline on 14 Nov".
- The app's words (slice 13.3): Rota, clock-in and clock-out, approved work, Ready to bill, Money in. Never roster, punch, Work Unit, unbilled or collections in anything shown; `tests/unit/words/old-words.test.ts` refuses them. A page in the menu has the menu's name as its title and heading; what it says today goes under the name (`PageHeader` `headline`).
- Short and plain; English that reads well to a site supervisor. No emoji, no exclamation marks.
- Money as ₦ with commas and two decimals in documents; whole naira in dashboards.
- Dates as "14 Nov 2026"; times in 24-hour Lagos time.

## Illustrations

Two drawings of every scene. The web app (the manager app, the admin portal, the entry pages and, from slice LP.2b, the worker app) shows the **shaded 3D figures** (owner, 16 Dec 2026, LP.2: they replace the flat ink scenes in empty states and onboarding); the landing's role pages keep the **black-ink scenes**. Ink: loose single-weight outlines, flat black fills for hair and trousers, white everywhere else, small speech bubbles with one icon (heart, thumbs up, clock, naira note). Shaded: the kit's grey-gradient figures (below) on ground shadows, with a glass speech bubble and one grey icon. Both carry warmth into a monochrome product without adding colour.

**Source**
- The scenes are original drawings in the Open Peeps style (Open Peeps by Pablo Stanley, openpeeps.com, CC0), drawn for Metalira in code. No artwork is copied or downloaded from the internet (owner decision, 17 Nov 2026).
- People look like Metalira's users: Nigerian workers and managers, with workwear where it fits (guard's cap, cleaner's apron, hi-vis vest, rider's helmet).
- Worker avatars are the exception to "nothing copied": unlike the scenes, they use the packaged CC0 Open Peeps artwork by Pablo Stanley that ships inside the DiceBear npm package, not drawings made for Metalira. This follows the earlier design decision that prescribed DiceBear; it is waiting on owner confirmation against the 17 Nov 2026 decision. If the owner says no, generate avatars from the kit's own `Head` (seeded hair, face, glasses) instead.
- Worker avatars before a photo is uploaded use the DiceBear `open-peeps` style seeded by worker id, so every worker keeps the same face (`src/lib/avatar.ts`, rendered on the server, no network calls; `<WorkerAvatar workerId name size>`). Black ink on white, inverted in dark mode. Once a person adds a picture it takes the avatar's place and is never inverted (`photo` on `<WorkerAvatar>`, `<PhotoFace>` for managers; docs/PROFILE_PICTURES.md). An avatar is not an illustration: 24–40px in table rows and up to 56px in headers is fine.
- Licences: DiceBear code (`@dicebear/core`, `@dicebear/collection`) is MIT; the Open Peeps artwork in the `open-peeps` style is CC0 1.0, free for commercial use, no attribution required (see the licence file in `@dicebear/open-peeps`).
- Only use images you have the rights to. Do not copy illustrations found online without a licence.

**How they are built**
- Scenes are React components, not files in `public/illustrations/`: inline SVG, so `currentColor` and CSS variables follow the theme. Render with `<Illustration name size decorative>` (`src/components/illustration.tsx`); the ink scenes live in `src/components/illustrations/` and share one drawing kit (`ink.tsx`).
- Every name also has a shaded scene (`src/components/illustrations/shaded.tsx`, figures from `figures.tsx`), drawn in the same viewBox at the same slot size. By default `<Illustration>` draws both and the page frame picks: inside `.fx-figures` (the manager app, the admin portal, the entry pages, the worker app) the shaded one shows, elsewhere the ink one. `variant="ink"` or `variant="shaded"` draws one only. Call sites don't change.
- People come from the kit's `<Person>`: give each person in a scene their own `build` (regular, slim, wide, tall, short), `stance` (together, apart, lean-left, lean-right) and, where it helps, a three-quarter `turn`. Every outline is redrawn by `sketch()` with a seeded wobble and a slight shoulder and hip tilt, so no two people are the same drawing.
- Mouths are outlines, never solid shapes: a filled mouth turns into a bright white grin on a dark face in dark mode. A `grin` on a person drawn small (the 160px scenes) is drawn as an open `smile`, because its outline and teeth close into a blob at that line weight.
- `IllustrationName` is the union of every scene name. Add a scene to the kit's files and a row to the slot table below in the same pull request.
- The gallery at `/design-system` shows every scene at its size, in light and dark, both the ink and the shaded drawing, plus sample avatars.

**Rules**
- Ink scenes: lines and solid fills in `currentColor` (`fg`: #0A0A0A light, #FAFAFA dark). The "white" areas use `var(--bg)`, so the whole drawing inverts in dark mode. No hex values, no grey shading, no gradients, no opacity.
- Shaded scenes: colours only from the `--fig-*` tokens (grey gradients mixed from `fg` and `bg`, so clothing inverts; skin a fixed dark warm-neutral in both themes); no signal.
- At most one small accent in `var(--signal)` per scene (a bubble icon or a single small object), wrapped in the kit's `<Accent>`.
- Stroke looks 2–2.5px at display size; `<Illustration>` works out the stroke width for the slot size. When CSS shrinks a scene below its slot (the landing hero on phones, through `max-w-full`), pass `lineAt` with the height the lines are set for: the hero uses `lineAt={280}`, about 2px at 390px wide and about 2.5px at full size.
- Sizes (height): 160px in empty states, 240px in onboarding and success screens, 96px in the worker app, 320px for the landing hero. Never in tables, forms, payslips, invoices or PDFs.
- One illustration per screen at most. Always beside a sentence of copy; never decorative filler. Pass `decorative` (`aria-hidden`, the `alt=""` case) when the copy already says it; otherwise the scene's own description is its accessible name.

**Slots**
| Name | Screen | Phase | Size |
| --- | --- | --- | --- |
| welcome | Sign-up, beside the form (xl and up; hidden on phones so the form stays above the fold) | 1 | 240 |
| import-people | Empty People list; also My team with no reportees (the `team-empty` slot, 4.7: this scene fits); also Settings > Certificates and People > Certificates with no types yet (the `certificate-types-empty` slot, L2.16: this scene fits) | 1 | 160 |
| no-approvals | Empty bank-detail approvals | 1 | 160 |
| clock-in | Worker app home, today's shift card with no shift | 1 | 96 |
| worker-profile | Worker app Me, no requests yet; also Me > Certificates with none on file (the `certificates-empty` slot, L2.16: this scene fits) | 1 | 96 |
| no-clients | Empty Clients | 2 | 160 |
| inbox-empty | Worker app inbox, no messages yet (worker holding up an empty envelope) | 3 | 96 |
| roster-empty | Empty rota week | 3 | 160 |
| all-covered | No uncovered shifts; also Timesheets when every day in the period is decided (the `timesheets-clear` slot, 4.3: this scene fits), and Incidents with none logged (the `incidents-empty` slot, L2.17: this scene fits); also People > Certificates when nothing expires in the window (the `certificates-clear` slot, L2.16: this scene fits) | 3 | 160 |
| offline | Worker app offline state (person, phone, crossed-out cloud) | 3 | 160 |
| leave-empty | No leave requests (HR and line managers): manager beside an empty in-tray | 4 | 160 |
| leave-approved | Leave approved success screen (person heading off with a suitcase) | 4 | 240 |
| payroll-ready | Payroll run ready for approval | 5 | 160 |
| payslip-empty | Worker app payslips, none yet (cropped to head and shoulders) | 5 | 96 |
| no-invoices | Empty Invoices; also Ready to bill when nothing is waiting to be billed (the `unbilled-clear` slot, 6.1: this scene fits) | 6 | 160 |
| all-collected | Money in, nothing outstanding | 6 | 160 |
| no-projects | Empty Projects | 8 | 160 |
| not-found | Page not found (404): a security guard holding a folded map upside down (its pin points up), a question mark in a speech bubble (the accent). A whole screen of its own, so the onboarding size | 404 | 240 |
| hero-crew | Was the landing hero: guard, cleaner, supervisor, rider (480 × 320). Replaced on the landing by the shaded 3D crew (LP.1, below); kept in the kit and the gallery | Landing | 320 |
| role-owner | The role scenes were on `/for/*` until LP.5 and are kept in the kit and the gallery. For owners: manager and a rising chart | Landing | 160 |
| role-hr | For HR: profile cards | Landing | 160 |
| role-finance | For finance: calculator and naira note | Landing | 160 |
| role-operations | For operations: clipboard and map pin | Landing | 160 |
| role-worker | For workers: hi-vis worker tapping a phone | Landing | 160 |
| role-freelancer | For freelancers and sole proprietors: a freelancer holding up an invoice, a naira sign in a speech bubble (the accent) | Landing (3.0) | 160 |
| lira-chat | Was the landing's "Meet Lira" scene: manager on a phone, her message and a reply card with a confirm button (the accent). Replaced on the landing by the Lira showcase (LP.1, Lira is live); kept in the kit and the gallery | Landing | 160 |

Each slot's shaded scene (LP.2): one to four figures (guard, cleaner, supervisor, rider, manager) and a glass bubble icon, chosen to match the ink scene. welcome: manager and supervisor, office building. import-people: manager, staff cards. no-approvals and all-collected: manager, tick. clock-in: guard, clock. worker-profile: cleaner, ID card. inbox-empty: rider, envelope. no-clients: supervisor, map pin. roster-empty: supervisor, calendar. all-covered: guard, cleaner and rider, tick. offline: rider, crossed-out cloud. leave-empty: manager, calendar. leave-approved: cleaner, sun. payroll-ready: manager, naira. payslip-empty: supervisor, payslip. no-invoices: manager, envelope. no-projects: supervisor and manager, chart. not-found: guard, question mark. hero-crew: guard, cleaner, supervisor and rider. Role scenes: manager or supervisor with their role's icon.

**Shaded 3D figures (LP.1, kit shared with the scenes since LP.2).** Standalone figures outside the `<Illustration>` registry: `src/components/illustrations/figures.tsx` (`ShadedFigure`).
| Name | Screen | Size |
| --- | --- | --- |
| guard, cleaner, supervisor, rider, manager | Were the landing hero and its clock-in phone (LP.1). Gone from the landing since LP.4; the app's scenes still use them | |

Still to draw when its phase needs it: search with no results. Add the slot here first. The "Something went wrong" page (`global-error.tsx`) stays without a scene: it replaces the root layout when something has failed, so it keeps to the logo and one sentence.

## Marketing pages

**The landing and the role pages (slices LP.4 and LP.5, owner 23 Dec 2026: "less AI sloppy", keep our colours).** They show the real product; the landing draws nothing else but one motif. Header, footer, type and colours are shared.

- **Colour, the one exception.** On these pages `signal` may also colour part of a heading, the active tab, the product frame's edge (with a 10% tint ring) and one accent a picture. The main button stays `fg`. No other hue: a loss is `signal` beside the copy, and red only inside a picture of the app, where it is red.
- **Headings** are Space Grotesk 500 in two tones, with no small label above them. At most one idea a section, and no two sections share a layout. Lines and space separate things, not cards. No figures, tilt, glow or glass.
- **The motif** is the brand mark's grid. `landing/nigeria.ts` holds Nigeria's border and the Niger and Benue as points; `NigeriaMap` draws them as dots, grey for most and ink near the sample clock-ins, which light up in turn (all still with reduced motion). The mark's bar (a dot stretched) marks the chosen item in a list and the end of the shift line.
- **Pictures of the app** (`landing/screens.tsx`, `app-frame.tsx`, `phones.tsx`, `documents.tsx`, `organisation-pictures.tsx`) copy the pages under `src/app/app` and `src/app/m`: same words, order and number formats, the app's own charts, `Status` and worker messages. **When one of those pages changes, change its picture.** They leave out rows a small frame has no room for (charts and long notes on Timesheets and Invoices), never add any. Each is `inert`, with a sentence for screen readers.
- **One made-up company** (`landing/sample.ts`, Palmgrove Services): totals are worked out there, so the pay run, invoices, payslip and profit by site agree (`tests/unit/marketing-landing.test.ts`).
- **Photographs** are only the ones the owner gave (23 Dec 2026), in `landing/photos/`: 5 of the 9 are on the landing, one treatment for all (loud colours calmed by about a third, skin and greys left alone), 12px corners, at most 1600px wide and 200 KB, `next/image` with `sizes`, lazy, blurred until loaded. The alt text says what is shown; never a caption, a name, a quote or a customer. No screen of ours is placed on a device in a photograph; one piece of the app overlaps one photograph's edge, once. The hero has none. A kind of organisation with no fitting photograph shows a piece of the app instead.
- **Role pages** (`src/components/marketing/role-pages/`, one file each; copy in `roles.ts`, shared parts in `role-page.tsx`). Each opens on the one thing that reader cares about and has its own order and layouts, never one template: owners the money overview running off the page's edge; HR one person's record; finance the pay run at its bank file; operations the rota, attendance and timesheets as tabs; workers a photograph with the phone over it; freelancers one invoice. All keep three "today, then with the app" pairs (`Change`), a task list, their own last line, and Lira on every page but the workers' one. Pictures the landing doesn't have are in `landing/role-screens.tsx`. Two photographs, on operations and workers; no photograph is on two pages. Only what the app does: no quotes, no cash forecast.
- **Weight.** Everything but the tabs, the list of organisations and the Lira section is drawn on the server with no script.

## Documents (PDF)

Every company PDF (client invoices with deposit and final invoices, credit notes, receipts and a cancelled receipt's copy, the client service report, workers' payslips) is drawn by @react-pdf/renderer through one theming layer: `src/lib/pdf-theme.ts` (styles, defaults, colour checks) and `src/server/pdf/theme.tsx` (the shared header, party blocks, line table, totals, Soft panel, notes and footer). A template keeps its own words, columns and order; the company's style changes only the look (slice PDF.1, owner 17 Dec 2026; details in `docs/PDF_STYLES.md`).

- **Styles.** Classic (today's look: white page, Inter, thin grey lines, grey panels; Main colours the titles when dark enough and the payslip's pay box), Bold header (a band of Main across the top with the logo on a white tile, an Accent strip under it, filled Main table heads, Soft shading on every other row, the total in an Accent bar, panels edged in Accent) and Modern minimal (a 3-point Accent line on every page, the company small at the top right, a large title, hairlines, the total large in Accent under an Accent rule).
- **Colours.** Main: header band, table headers, title rule. Accent: the total and highlights. Soft: row shading and summary panels. Defaults (every company until an owner or super admin picks on Settings > Documents and PDFs): Classic, Main #0A0A0A, Accent #6D4CFF, Soft #F4F4F5. Metalira's own subscription invoice always uses the defaults.
- **Readable whatever is picked.** Text on Main and Accent is white or #0A0A0A, whichever contrasts more; a Main or Accent that can't reach 4.5:1 with either, an Accent under 3:1 on white, or a Soft under 4.5:1 for #0A0A0A text is refused with a suggested shade. Labels and notes on coloured fills keep 4.5:1. Luminance contrast carries into greyscale printing; totals are bold and larger, never colour alone.
- **Type.** Inter (embedded, has ₦) for everything in Classic and for body text everywhere; Space Grotesk (embedded, has ₦) for the company name, title and large total in Bold header and Modern minimal. Labels are uppercase 7 to 8 pt with letter-spacing of 0.7 or less (so the text extracts as whole words).
- **Layout.** A4, 36-point top, 56-point bottom and 40-point side margins. The footer (who made it, when, "Page x of y") sits 36 points above the page's bottom edge on every page, anchored from the top. Table heads repeat on every page; a row never splits; the totals and the payment panel each stay whole.
- **Words.** The same in every style, sentence case, money as `formatNaira()` gives it. No illustration on any PDF.
- **Posted documents never change look.** A stored PDF is never made again; a PDF made later for an earlier document uses the style in force at that document's posting, issue or release.

## App-wide effects (owner, 16 Dec 2026)

Slice LP.1 built them for the landing and `/for/*`, which no longer use them (LP.4, LP.5); slice LP.2 takes them across the web app ("Everywhere"): the entry pages (sign-in, sign-up, set password, invites, the admin sign-in and code pages, legal pages, 404, the maintenance page and the other signed-out pages under `src/app/(auth)`), the manager app (`/app`) and the admin portal (`/admin`). The worker app (`/m`) follows it from LP.2b, kept light for cheap phones (`.fx-worker`): backdrop blur only on the bottom nav and the sticky top bar, cards with soft shadows and no blur, a CSS-only press on buttons and tiles (a ripple on the big primary buttons), no pointer layer and no loading screen. PDFs, emails and printed views are unchanged. Shared code: `src/app/effects.css` (tokens and rules), `src/components/effects/` (the pointer layer, the effects-level script, the loading screen, the entry backdrop).

- **Shaded 3D figures.** Original figures drawn in code (inline SVG), Open Peeps in spirit: Nigerian workers and managers in workwear (guard's cap, cleaner's apron and head wrap, supervisor's hi-vis vest and hard hat, rider's helmet, manager's gele and blazer). Volume comes from grey gradients mixed from `fg` and `bg` (`--fig-*` in `src/app/effects.css`), so they invert with the theme. Nothing copied or downloaded. They replace the flat ink scenes in the app's empty states and onboarding (Illustrations, above). DiceBear worker avatars are unchanged.
- **Glow and glass: white, black and grey only.** The cursor glow, card edge light and frosted glass never use signal; signal stays for links, focus, selected rows and the active nav. Glass falls back to a solid `bg` (or `surface` in dark) where `backdrop-filter` is unsupported. Text on glass keeps 4.5:1 in both themes.
- **Soft shadows** on glass cards, panels, KPI tiles, tables, dialogs, menus and sheets (Shape and spacing).
- **The app frame** (`.fx-app`): faint roster dots and two grey pools fixed behind the page; a frosted sidebar and a frosted top bar that sticks from lg up (it wraps on phones and scrolls away there); every `rounded-lg|xl border` card translucent with a top rim and a soft shadow; KPI tiles, empty states and the home header frosted (`.fx-frost`); menus, selects and sheets frosted while a page with the look is open (`<html data-look>`); a 180 ms opacity fade as a page's content arrives. A card opts out with `data-no-fx`.
- **Tables and numbers stay upright and sharp.** Table frames are solid (never blurred) with a soft shadow and a row highlight under the pointer; they never tilt. Cards lean at most 4° (KPI tiles, small cards), 1° when they hold a form or are taller than 320px, and not at all while a button is held or a field inside has focus. A card carries a transform only while the pointer is on it.
- **Motion** is transform and opacity only. Pointer effects (tilt up to 4° in the app; none on marketing pages since LP.5, edge light, cursor glow) run only with a mouse (`pointer: fine`), through one delegated, frame-throttled listener a page. The loading screen (the logo's dots filling in, under 900 ms) shows once per browser session on the landing or an entry page, never with reduced motion, over a page that is already rendered.
- **Effects level** (`<html data-effects>`, set before first paint): `off` with reduced motion (nothing moves; glass and shadows stay); `lite` when the device reports 4 GB of memory or less, 4 cores or fewer, or Save-Data (no blur, no tilt, no glow; translucent surfaces and soft shadows stay); `full` otherwise. Without the script the page shows the static look, so there is no flash and no layout shift.
- **Lira is live.** No "Coming soon" anywhere; Lira's chip reads "Available now" (a word and a solid dot). The landing's Lira section is a sample conversation with made-up data, never the real assistant.
