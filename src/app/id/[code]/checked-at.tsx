"use client";

import { useEffect, useState } from "react";

/** A page left open, or opened again from the browser's memory, says it is old. */
export function CheckedAt({ at, timeZone }: { at: string; timeZone: string }) {
  const [old, setOld] = useState(false);
  useEffect(() => {
    const look = () => setOld(Date.now() - new Date(at).getTime() > 5 * 60_000);
    look();
    const timer = setInterval(look, 15_000);
    return () => clearInterval(timer);
  }, [at]);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
  return (
    <p className="m-0 text-sm text-[#52525b]" role="status">
      {old ? `This check is old (${time}). Scan the card again.` : `Checked ${time}`}
    </p>
  );
}
