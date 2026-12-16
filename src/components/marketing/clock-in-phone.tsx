import { ShadedFigure } from "./figures";

/**
 * The worker app on a phone, clocking in (slice LP.1). CSS only (marketing.css `.clock-demo`):
 * the button is pressed, location and selfie are checked, then the phone shows the clock-in
 * saved. It pauses off screen and in a hidden tab, and with reduced motion it shows the last
 * frame. Sample data; decorative, so the copy beside it says what it shows.
 */
export function ClockInPhone() {
  return (
    <div
      aria-hidden="true"
      data-play
      data-testid="clock-in-phone"
      className="clock-demo relative mx-auto flex w-full max-w-[420px] items-end justify-center"
    >
      <div className="figure-bob relative z-0 -mr-10 w-[38%] shrink-0 self-end sm:-mr-12">
        <ShadedFigure role="guard" id="clock-guard" />
      </div>
      <div
        data-tilt
        className="glass shadow-float relative z-10 w-[230px] shrink-0 rounded-[34px] p-2.5"
      >
        <div className="flex h-[400px] flex-col overflow-hidden rounded-[26px] border border-line bg-background">
          <div className="flex items-center justify-between px-4 pt-3 pb-2 text-[11px] font-medium text-fg-muted tabular-nums">
            <span>06:52</span>
            <span className="h-1.5 w-12 rounded-full bg-line" />
            <span>No data</span>
          </div>
          <div className="flex flex-1 flex-col gap-3 px-4 pt-2">
            <span className="type-label text-fg-muted">Today</span>
            <div className="flex flex-col gap-1 rounded-xl bg-surface p-3">
              <span className="text-[14px] font-semibold">Lekki Estate Gate B</span>
              <span className="text-[13px] text-fg-muted tabular-nums">Day shift · 07:00–19:00</span>
            </div>
            <div className="relative mt-auto mb-4 h-[150px]">
              <div data-step="press" className="absolute inset-x-0 bottom-0">
                <span className="flex h-14 w-full items-center justify-center rounded-xl bg-foreground text-[16px] font-semibold text-background">
                  Clock in
                </span>
              </div>
              <span
                data-step="tap"
                className="absolute bottom-3 left-1/2 -ml-5 size-10 rounded-full border-2 border-foreground/60 bg-foreground/10"
              />
              <ul data-step="checks" className="absolute inset-x-0 bottom-0 m-0 flex list-none flex-col gap-2 p-0">
                {["At the site", "Selfie taken", "Time from the phone"].map((check) => (
                  <li
                    key={check}
                    className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]"
                  >
                    <span className="inline-block size-2 rounded-full bg-current" />
                    {check}
                  </li>
                ))}
              </ul>
              <div
                data-step="done"
                className="absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-xl border-[1.5px] border-foreground p-3"
              >
                <span className="flex items-center gap-2 text-[15px] font-semibold">
                  <span className="inline-block size-2 rounded-full bg-current" />
                  Clocked in at 06:52
                </span>
                <span className="text-[13px] leading-snug text-fg-muted">
                  Saved on this phone. It sends when the network returns.
                </span>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-5 border-t border-line px-2 py-2 text-center text-[10px] font-medium text-fg-muted">
            {["Home", "Clock", "Leave", "Payslips", "Me"].map((tab) => (
              <span key={tab} className={tab === "Clock" ? "text-foreground" : undefined}>
                {tab}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
