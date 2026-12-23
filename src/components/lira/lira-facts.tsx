"use client";

import { useSay } from "@/components/words";
import { LIRA_TRANSFER_NEVER, LIRA_TRANSFER_NOTICE } from "@/lib/messages/consent";

/**
 * What Lira reads, what it may do and where the question goes: one wording, shown beside the switch
 * (Settings > Lira) and on Home's offer to turn it on (slice 13.6). The transfer line is the
 * lawyer's own (src/lib/messages/consent.ts).
 */
export function LiraFacts({
  supervisors,
}: {
  /** Whether crew supervisors are offered Lira too (`liraSupervisorsOn`, slice L2.21). */
  supervisors: boolean;
}) {
  const say = useSay();
  return (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-fg-muted">
      <li>
        Lira answers managers&apos; questions from the same records and screens they can open.
        {supervisors ? " Crew supervisors can ask about their own crew in the worker app." : null}
      </li>
      <li>
        It never sees full NIN, BVN, bank or RSA numbers. It can prepare a change as a card, and
        nothing changes until the person presses Confirm.
      </li>
      <li>
        {LIRA_TRANSFER_NOTICE} {LIRA_TRANSFER_NEVER}{" "}
        {say(
          " Turning Lira on is your company's choice, and your company tells its {staff} (the worker app's notice says so).",
        )}
      </li>
    </ul>
  );
}
