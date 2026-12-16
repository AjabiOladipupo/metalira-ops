# Phase 10: UI improvements

Owner, 16 Dec 2026: "Approve all of them, build and merge". An audit of three pages (payroll run, timesheets, worker
app) with the improve-ui skill and the ui-ux-pro-max checklist, measured against `docs/DESIGN_SYSTEM.md` and the
prototype screens. Only changes the design system already supports were proposed; each was shown to the owner as a
before and after screenshot at 390px and 1440px.

## 10.1 What was built (styling only, no migration, no behaviour change)

| Id | Page | Change |
|---|---|---|
| A-1 | Payroll list and run header | "Off-cycle" chip corners 8px to 4px (`rounded-sm`, the small-chip radius) |
| A-2 | Payroll list | "New off-cycle run" description in the body font (`font-sans`), as "Prepare a run" |
| B-1 | Timesheets | Row hours 15px semibold body font, as the prototype (was 18px bold display font) |
| A-px1 | Payroll list and run | Links inside tables (run month, Review, Explain) at least 44px tall |
| A-px2 | Payroll run | Back, Next and "Select all shown" 44px tall |
| A-px3 | Every manager page | Top bar menu, notifications and account buttons 44px |
| B-px1 | Timesheets (and every Filters toggle) | Period picker, "Approve N clean" and Filters 44px tall |
| C-px1 | Worker app Payslips | Pay estimate "Refresh" 44px tall |

## Not proposed (conflict with the design system)

Darker control borders (contrast 1.27:1 flagged), larger 12 and 13px text on phones, red and green for destructive
and status colours, and moving the Lira avatar off list rows. Each needs a design system change first; the owner
decides.
