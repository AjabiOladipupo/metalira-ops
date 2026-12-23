import { LogoMark } from "@/components/logo";
import { formatNaira } from "@/lib/money";
import { workerMessages } from "@/lib/messages/worker";
import { cn } from "@/lib/utils";

import { TAKE_HOME } from "./documents";
import { Glyph, type GlyphName } from "./glyph";
import { PAYSLIP, sum } from "./sample";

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
  network = "No network",
  className,
  children,
}: {
  describe: string;
  active: string;
  network?: string;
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
          <span className="font-medium text-fg-muted">{network}</span>
        </div>
        {children}
        <div className="mt-auto grid shrink-0 grid-cols-5 border-t border-line px-2.5 pt-2.5 pb-4 text-[10px] font-medium text-fg-muted">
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
              className="flex h-[72px] flex-col justify-between rounded-xl bg-surface p-3 text-[13px] font-semibold"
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

/** The bar with a back arrow and a title that every inner screen of the worker app has. */
function Bar({ title }: { title: string }) {
  return (
    <span className="flex items-center gap-3 border-b border-line px-3.5 pt-2 pb-3 font-display text-[17px] font-bold">
      <Glyph name="left" className="size-5" />
      {title}
      <Glyph name="mail" className="ml-auto size-[18px]" />
    </span>
  );
}

const small = "font-display text-[10px] font-medium tracking-[0.06em] uppercase text-fg-muted";

const SHIFTS = [
  [copy.shifts.today, "07:00–19:00", "Main gate"],
  [copy.shifts.tomorrow, "07:00–19:00", "Main gate"],
  ["Thu 26 Nov", "19:00–07:00", "Night gate"],
  ["Fri 27 Nov", "19:00–07:00", "Night gate"],
] as const;

/** My shifts (src/app/m/(app)/shifts). */
export function PhoneShifts({ className }: { className?: string }) {
  return (
    <Phone
      describe="My shifts on the worker app: the next 14 days, each with its hours, post and place."
      active={copy.nav.home}
      network="4G"
      className={className}
    >
      <Bar title={copy.shifts.title} />
      <span className="flex flex-col gap-3 px-3.5 pt-4">
        <span className={small}>{copy.shifts.upcoming}</span>
        {SHIFTS.map(([day, hours, post]) => (
          <span key={day} className="flex flex-col gap-1.5">
            <span className="text-[13px] font-semibold">{day}</span>
            <span className="flex flex-col gap-0.5 rounded-xl border border-line px-3.5 py-2.5">
              <span className="font-display text-[19px] leading-tight font-bold tabular-nums">
                {hours}
              </span>
              <span className="text-[13px]">{copy.shifts.where(post, "Apapa Warehouse")}</span>
            </span>
          </span>
        ))}
      </span>
    </Phone>
  );
}

/** Leave (src/app/m/(app)/leave): days left, what waits, and the form. */
export function PhoneLeave({ className }: { className?: string }) {
  return (
    <Phone
      describe="Leave on the worker app: 9 days of annual leave left of 12, a request with the line manager, and the form to ask for leave."
      active={copy.nav.leave}
      network="4G"
      className={className}
    >
      <Bar title="Leave" />
      <span className="flex flex-col gap-3.5 px-3.5 pt-4">
        <span className="grid grid-cols-2 gap-2">
          {(
            [
              ["9", "Annual leave left of 12"],
              ["12", "Sick leave left of 12"],
            ] as const
          ).map(([n, text]) => (
            <span key={text} className="flex flex-col gap-0.5 rounded-xl bg-surface p-3">
              <span className="font-display text-[25px] leading-none font-bold tabular-nums">
                {n}
              </span>
              <span className="text-[12px] text-fg-muted">{text}</span>
            </span>
          ))}
        </span>
        <span className="flex flex-col">
          <span className={cn(small, "mb-1")}>Waiting for a decision</span>
          <span className="flex flex-col gap-1 border-b border-line py-2.5 text-[14px]">
            Annual leave · 14–18 Dec
            <span className="flex items-center gap-1.5 text-[12px] text-fg-muted">
              <span className="size-2 rounded-full border-[1.5px] border-foreground" />
              With line manager · 5 days
            </span>
          </span>
        </span>
        <span className="flex flex-col gap-2.5 text-[13px]">
          <span className="font-display text-[17px] font-medium">Ask for leave</span>
          <span className="flex gap-2">
            <span className="rounded-full bg-foreground px-3.5 py-2 font-medium text-background">
              Annual leave
            </span>
            <span className="rounded-full border border-line px-3.5 py-2 font-medium">
              Sick leave
            </span>
          </span>
          <span className="grid grid-cols-2 gap-2">
            {["From", "To"].map((text) => (
              <span key={text} className="flex flex-col gap-1 font-medium">
                {text}
                <span className="h-10 rounded-lg border border-line" />
              </span>
            ))}
          </span>
          <span className="grid h-11 place-items-center rounded-lg bg-foreground text-[14px] font-semibold text-background">
            Send request
          </span>
        </span>
      </span>
    </Phone>
  );
}

/** One released payslip (src/app/m/(app)/payslips/payslip-detail.tsx). */
export function PhonePayslip({ className }: { className?: string }) {
  const gross = sum(PAYSLIP.earned.map(([, k]) => k));
  const whole = (kobo: bigint) => formatNaira(kobo, { whole: true });
  const line = "flex justify-between border-b border-line py-2 text-[13px] tabular-nums";
  return (
    <Phone
      describe={`A payslip on the worker app: received ${whole(TAKE_HOME)} for November 2026, with each amount earned and each amount taken out.`}
      active={copy.nav.payslips}
      network="4G"
      className={className}
    >
      <Bar title={copy.payslips.title} />
      <span className="flex flex-col gap-3 px-3.5 pt-3.5">
        <span className="flex flex-col gap-1 rounded-xl bg-foreground p-4 text-background">
          <span className={cn(small, "text-background opacity-70")}>
            {copy.payslips.youReceived("November 2026")}
          </span>
          <span className="font-display text-[36px] leading-none font-bold tabular-nums">
            {whole(TAKE_HOME)}
          </span>
          <span className="text-[12px] opacity-80">Pay date 25 Nov</span>
        </span>
        <span className="flex flex-col">
          <span className={small}>{copy.payslips.earned}</span>
          {PAYSLIP.earned.map(([name, kobo]) => (
            <span key={name} className={line}>
              {name}
              <span>{whole(kobo)}</span>
            </span>
          ))}
          <span className="flex justify-between py-2 text-[13px] font-semibold tabular-nums">
            {copy.payslips.grossPay}
            <span>{whole(gross)}</span>
          </span>
        </span>
        <span className="flex flex-col">
          <span className={small}>{copy.payslips.takenOut}</span>
          {PAYSLIP.takenOut.map(([name, kobo]) => (
            <span key={name} className={line}>
              {name}
              <span>−{whole(kobo)}</span>
            </span>
          ))}
        </span>
      </span>
    </Phone>
  );
}
