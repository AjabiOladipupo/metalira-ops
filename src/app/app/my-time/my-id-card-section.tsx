import { MyIdCardView } from "@/components/my-id-card";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import {
  readManagerIdCardNoticeAction,
  removeManagerIdCardPictureAction,
} from "@/server/people/id-card-actions";
import { loadMyIdCard } from "@/server/people/id-cards";

/** A linked manager's own ID card (slice ID.1). Nothing while the company doesn't use cards. */
export async function MyIdCardSection() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const mine = await loadMyIdCard(await createServerSupabase(), active.organisationId);
  if (!mine?.enabled) return null;
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid="my-time-id-card"
    >
      <h2 className="m-0 type-h3">My ID card</h2>
      <MyIdCardView
        mine={mine}
        checkedAt={new Date().toISOString()}
        timeZone={mine.timeZone}
        pictureHref="/app/settings/account"
        actions={{
          readNotice: readManagerIdCardNoticeAction,
          removePicture: removeManagerIdCardPictureAction,
        }}
      />
    </section>
  );
}
