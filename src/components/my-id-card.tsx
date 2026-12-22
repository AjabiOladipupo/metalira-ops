import Link from "next/link";

import { IdCardNotice, IdCardPhone, RemoveCardPicture } from "@/components/id-card-phone";
import { ID_CARD_NOTICE } from "@/lib/id-card-notice";
import type { IdCardActionState } from "@/lib/id-card-state";
import { MY_STOP_TEXT } from "@/lib/id-cards";
import { formatDate, lagosToday } from "@/lib/dates";
import type { MyIdCard } from "@/server/people/id-cards";

/** One's own ID card and everything it can be waiting for: the worker app and My time. */
export function MyIdCardView({
  mine,
  checkedAt,
  timeZone,
  pictureHref,
  actions,
}: {
  mine: MyIdCard;
  checkedAt: string;
  timeZone: string;
  /** Where one adds a profile picture. */
  pictureHref: string;
  actions: {
    readNotice: () => Promise<IdCardActionState>;
    removePicture: () => Promise<IdCardActionState>;
  };
}) {
  if (!mine.enabled) {
    return (
      <p className="m-0 text-[15px] text-fg-muted" data-testid="id-card-off">
        Your company doesn&apos;t use ID cards here.
      </p>
    );
  }
  const working = mine.card?.works ? mine.card : null;
  return (
    <div className="flex flex-col gap-4">
      {mine.face ? (
        <IdCardPhone face={mine.face} checkedAt={checkedAt} timeZone={timeZone} />
      ) : null}
      {working && !mine.face ? (
        <p className="m-0 text-[15px]">Your card can&apos;t be shown just now. Try again soon.</p>
      ) : null}
      {working?.hrPicture ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="hr-picture-note">
          HR added this picture for your card only
          {mine.noticeGivenAt
            ? `, and recorded giving you the notice below on ${formatDate(lagosToday(new Date(mine.noticeGivenAt)))}`
            : ""}
          .
        </p>
      ) : null}
      {mine.card && !working ? (
        <p className="m-0 rounded-xl border border-line px-4 py-3 text-[15px]" data-testid="id-card-stopped">
          {mine.card.stopped
            ? MY_STOP_TEXT[mine.card.stopped]
            : `Your last card ran to ${formatDate(mine.card.validUntil)}. Ask HR to renew it.`}
        </p>
      ) : null}
      {!mine.noticeRead || (working && mine.noticeGivenAt) ? (
        <IdCardNotice action={actions.readNotice} />
      ) : null}
      {!working && mine.noticeRead ? (
        mine.hasPicture ? (
          <p className="m-0 text-[15px]" data-testid="id-card-waiting">
            You&apos;re ready. HR checks your picture and makes your card.
          </p>
        ) : (
          <p className="m-0 text-[15px]" data-testid="id-card-needs-picture">
            <Link href={pictureHref}>Add your profile picture</Link>, then HR makes your card. No
            phone picture? HR can take one for the card.
          </p>
        )
      ) : null}
      {working && !mine.noticeGivenAt ? (
        <details className="text-sm">
          <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium underline underline-offset-4">
            What the card shows, and to whom
          </summary>
          <ul className="m-0 flex list-disc flex-col gap-2 pt-1 pl-5">
            {ID_CARD_NOTICE.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {working ? <RemoveCardPicture action={actions.removePicture} /> : null}
    </div>
  );
}
