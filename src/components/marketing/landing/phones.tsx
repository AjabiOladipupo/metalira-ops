import { LogoMark } from "@/components/logo";
import { workerMessages } from "@/lib/messages/worker";
import { cn } from "@/lib/utils";

import { Glyph, type GlyphName } from "./glyph";

/**
 * The worker app on a phone (slice LP.4), after src/app/m: its home, and the screen after a
 * clock-in with no network, in the app's own words (src/lib/messages/worker.ts). Straight on.
 */
const copy = workerMessages;

const NAV: readonly [GlyphName, string][] = [
  ["home", copy.nav.home],
  ["clock", copy.nav.clock],
  ["plane", copy.nav.leave],
  ["money", copy.nav.payslips],
  ["person", copy.nav.me],
];

function Phone({
  describe,
  active,
  className,
  children,
}: {
  describe: string;
  active: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("w-[290px] shrink-0", className)}>
      <p className="sr-only">{describe}</p>
      <div inert className="phone flex h-[600px] flex-col overflow-hidden bg-background">
        <div className="flex shrink-0 items-center justify-between px-6 pt-3.5 pb-1 text-[12px] font-semibold tabular-nums">
          06:52
          <span className="h-[18px] w-[18px] rounded-full bg-foreground" />
          <span className="font-medium text-fg-muted">No network</span>
        </div>
        {children}
        <div className="mt-auto grid shrink-0 grid-cols-5 border-t border-line pt-2.5 pb-4 text-[10px] font-medium text-fg-muted">
          {NAV.map(([icon, label]) => (
            <span
              key={label}
              className={cn(
                "flex flex-col items-center gap-1",
                label === active && "text-signal",
              )}
            >
              <Glyph name={icon} className="size-[18px]" />
              {label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const TILES: readonly [GlyphName, string][] = [
  ["calendar", copy.home.tiles.shifts],
  ["clock", "My hours"],
  ["plane", copy.home.tiles.leave],
  ["money", copy.home.tiles.payslips],
];

export function PhoneHome({ className }: { className?: string }) {
  return (
    <Phone
      describe="The worker app's home: today's shift at the main gate, 07:00 to 19:00, a big Clock in button, and shortcuts to shifts, hours, leave and payslips."
      active={copy.nav.home}
      className={className}
    >
      <div className="flex flex-col gap-3 px-3.5 pt-2">
        <span className="flex items-center gap-2 font-display text-[16px] font-semibold">
          <LogoMark size={18} />
          {copy.home.hello("Ibrahim")}
          <Glyph name="mail" className="ml-auto size-[18px]" />
          <span className="ml-1 grid size-8 place-items-center rounded-full bg-foreground font-sans text-[11px] font-semibold text-background">
            IM
          </span>
        </span>
        <span className="flex flex-col gap-1 rounded-xl border border-line px-3.5 py-3">
          <span className="font-display text-[10px] font-medium tracking-[0.06em] uppercase text-fg-muted">
            {copy.home.shiftLabel}
          </span>
          <span className="font-display text-[21px] leading-tight font-bold tabular-nums">
            07:00–19:00
          </span>
          <span className="text-[13px] font-medium">Main gate · Apapa Warehouse</span>
        </span>
        <span className="mx-auto my-3 flex size-[142px] flex-col items-center justify-center gap-1.5 rounded-full bg-foreground text-background shadow-[0_0_0_9px_var(--surface)]">
          <Glyph name="clock" className="size-10" />
          <span className="font-display text-[21px] font-bold">{copy.clock.homeButtonIn}</span>
        </span>
        <span className="grid grid-cols-2 gap-2.5">
          {TILES.map(([icon, label]) => (
            <span
              key={label}
              className="flex h-[78px] flex-col justify-between rounded-xl bg-surface p-3 text-[13px] font-semibold"
            >
              <Glyph name={icon} className="size-[19px]" />
              {label}
            </span>
          ))}
        </span>
      </div>
    </Phone>
  );
}

export function PhoneSaved({ className }: { className?: string }) {
  return (
    <Phone
      describe="After clocking in with no network: Clocked in at 06:52, saved on phone, will send when network returns."
      active={copy.nav.clock}
      className={className}
    >
      <span className="flex items-center gap-3 border-b border-line px-3.5 pt-2 pb-3 font-display text-[16px] font-semibold">
        <Glyph name="left" className="size-5" />
        {copy.clock.homeButtonIn}
      </span>
      <span className="flex flex-col gap-3 px-3.5 pt-8">
        <span className="grid size-14 place-items-center rounded-full bg-foreground text-background">
          <Glyph name="check" className="size-6" />
        </span>
        <span className="font-display text-[27px] leading-[1.12] font-bold">
          {copy.clock.clockedInAt("06:52")}
        </span>
        <span className="flex gap-2.5 text-[14px]">
          <Glyph name="saved" className="mt-0.5 size-[18px] text-signal" />
          {copy.clock.savedOffline}
        </span>
        <span className="text-[13px] text-fg-muted">{copy.clock.noteInsideSelfie}</span>
        <span className="mt-2 grid h-12 place-items-center rounded-lg border border-foreground text-[14px] font-semibold">
          {copy.clock.backHome}
        </span>
      </span>
      <span className="mt-auto flex flex-col gap-2 px-3.5 pb-3.5 text-[12px]">
        <span className="font-semibold text-fg-muted">Your recent clock-ins and clock-outs</span>
        <span className="flex justify-between rounded-xl border border-line px-3 py-2.5 text-[13px]">
          Clock in · 06:52
          <span className="font-semibold">Saved on phone</span>
        </span>
      </span>
    </Phone>
  );
}
