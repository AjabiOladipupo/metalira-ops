import type { Metadata } from "next";

import { TabletKiosk } from "../_components/tablet/tablet-kiosk";

export const metadata: Metadata = {
  title: "Clock-in tablet",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * The shared clock-in tablet (slice 3.4). Static and session-free, like the checkpoint page: the
 * service worker precaches it, so it opens with no network. Who the tablet is, is proved to
 * /api/tablet by its own secret; a worker proves who they are with their staff ID and PIN.
 */
export default function TabletPage() {
  return (
    <main className="flex flex-1 flex-col px-4 pt-3 pb-6">
      <TabletKiosk />
    </main>
  );
}
