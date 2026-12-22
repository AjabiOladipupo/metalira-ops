"use client";

import { useEffect, useState } from "react";

import { IdCardPhone } from "@/components/id-card-phone";
import { Button } from "@/components/ui/button";
import { todayIn } from "@/lib/dates";
import { lastQueueOwner } from "@/lib/offline/active-queue";
import { savedIdCard, type SavedIdCard } from "@/lib/offline/id-card";

/**
 * The signed-in person's ID card, read from the phone (docs/ID_CARDS.md "The card on the phone").
 * The page itself holds nobody's data. It opens at once when that is what they were opening.
 */
export function SavedCard() {
  const [card, setCard] = useState<SavedIdCard | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const owner = lastQueueOwner();
    if (!owner) return;
    let gone = false;
    savedIdCard(owner, todayIn("Africa/Lagos"))
      .then((saved) => {
        if (gone) return;
        setCard(saved);
        setOpen(window.location.pathname === "/m/me/id-card");
      })
      .catch(() => {
        // Storage blocked: the page says there's no network, as without a card.
      });
    return () => {
      gone = true;
    };
  }, []);
  if (!card) return null;
  if (open) {
    return (
      <div className="w-full text-left">
        <IdCardPhone
          face={card.face}
          checkedAt={card.checkedAt}
          timeZone={card.timeZone}
          live={false}
        />
      </div>
    );
  }
  return (
    <Button type="button" className="h-11 rounded-lg px-5" onClick={() => setOpen(true)}>
      Show my ID card
    </Button>
  );
}
