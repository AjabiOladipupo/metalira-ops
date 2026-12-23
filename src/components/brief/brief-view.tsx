import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { LiraAvatar } from "@/components/lira-avatar";
import {
  BRIEF_NOTE,
  briefOffText,
  greeting,
  noBriefText,
  type Brief,
  type BriefActionResult,
  type BriefState,
} from "@/lib/brief";
import { formatShortDay } from "@/lib/roster";

import { BriefOpened, type OnBriefSeen } from "./brief-seen";
import { BriefSwitch } from "./brief-switch";

const NOTE = "m-0 rounded-xl bg-surface px-4 py-3 text-[15px]";

/** Lira's face beside what she says, as a message nobody can answer. */
function FromLira({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-background">
        <LiraAvatar size={40} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-4 rounded-xl border border-line bg-background p-4">
        {children}
      </div>
    </div>
  );
}

/** The brief's place while its reads run. */
export function BriefSkeleton() {
  return (
    <div aria-hidden className="flex items-start gap-3">
      <span className="size-11 shrink-0 rounded-full bg-surface" />
      <span className="h-72 flex-1 rounded-xl bg-surface" />
    </div>
  );
}

/**
 * The morning brief's page in both apps (slice ML.1): read only, one line a fact, each a link to the
 * screen it came from. `brief` is null when there is none to read now.
 */
export function BriefView({
  company,
  mine,
  brief,
  home,
  alertsHref,
  onSwitch,
  onSeen,
}: {
  /** Named on the manager app's page, where a person may have more than one. */
  company?: string | null;
  mine: { userId: string; organisationId: string; name: string | null; state: BriefState } | null;
  brief: Brief | null;
  home: "/app" | "/m";
  /** Where they set phone alerts (slice ML.2); null while there are none to set. */
  alertsHref: string | null;
  onSwitch: (input: { on: boolean }) => Promise<BriefActionResult>;
  onSeen: OnBriefSeen;
}) {
  if (!mine) {
    return (
      <p className={NOTE} role="alert">
        Couldn&apos;t open your brief just now. Reload the page to try again.
      </p>
    );
  }
  const { state } = mine;
  if (state.state !== "on") {
    return (
      <p className={NOTE} data-testid="brief-none">
        {briefOffText(state.state)}
      </p>
    );
  }
  const none = state.stopped ? null : noBriefText(state);
  return (
    <div className="flex max-w-2xl flex-col gap-5" data-testid="brief">
      <FromLira>
        {state.stopped ? (
          <p className="m-0 text-[15px]" data-testid="brief-none">
            You stopped your morning brief. Start it again and it comes at {state.time} on the days
            you work.
          </p>
        ) : none ? (
          <p className="m-0 text-[15px]" data-testid="brief-none">
            {none}
          </p>
        ) : brief ? (
          <>
            <BriefOpened
              day={{ userId: mine.userId, organisationId: mine.organisationId, on: state.today }}
              onSeen={onSeen}
            />
            <div className="flex flex-col gap-1">
              <p className="m-0 text-sm text-fg-muted">
                {formatShortDay(state.today)}
                {company ? ` · ${company}` : ""}
              </p>
              <h2 className="m-0 type-h3 break-words">{greeting(mine.name, state.morning)}</h2>
              <p className="m-0 text-[15px]" data-testid="brief-headline">
                {brief.headline}
              </p>
            </div>
            {brief.lines.length > 0 ? (
              <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
                {brief.lines.map((line) => (
                  <li key={line.key}>
                    <Link
                      href={line.href}
                      data-testid={`brief-${line.key}`}
                      className="-mx-2 flex min-h-14 items-center gap-3 rounded-lg px-2 py-2.5 text-foreground no-underline hover:bg-surface hover:text-foreground"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-sm text-fg-muted">{line.title}</span>
                        <span className="text-[15px] font-medium break-words tabular-nums">
                          {line.text}
                        </span>
                      </span>
                      <ChevronRight
                        strokeWidth={1.75}
                        className="size-4 shrink-0 text-fg-muted"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {brief.more > 0 ? (
              <p className="m-0 text-[15px]">
                <Link href={home}>And {brief.more.toLocaleString("en-NG")} more on Home</Link>
              </p>
            ) : null}
            {brief.unchecked ? (
              <p className="m-0 text-sm text-fg-muted" data-testid="brief-unchecked">
                {brief.unchecked} Reload the page to try again.
              </p>
            ) : null}
          </>
        ) : (
          <p className="m-0 text-[15px]" role="alert">
            Couldn&apos;t put your brief together just now. Reload the page to try again.
          </p>
        )}
      </FromLira>
      <div className="flex flex-col gap-3 pl-14">
        <p className="m-0 text-sm text-fg-muted">{BRIEF_NOTE}</p>
        {alertsHref && !state.stopped ? (
          <p className="m-0 text-[15px]">
            <Link href={alertsHref} data-testid="brief-alerts-link">
              Phone alerts
            </Link>{" "}
            can tell you when it is ready.
          </p>
        ) : null}
        <BriefSwitch key={String(state.stopped)} stopped={state.stopped} action={onSwitch} />
      </div>
    </div>
  );
}
