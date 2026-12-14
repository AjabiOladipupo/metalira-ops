"use client";

import { Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

/**
 * Slice AP.4: Metalira's announcements at the top of the manager app. Plain text only (React
 * escapes it; nothing is read as HTML or a link). Dismissed per browser: the dismissed ids live in
 * localStorage, every read and write wrapped, so a private window or blocked storage just shows
 * the banner again. Hidden until mounted, so a dismissed banner never flashes.
 */

export interface Announcement {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning";
}

const KEY = "metalira.dismissed-announcements";

function readDismissed(): string[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeDismissed(ids: string[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ids.slice(-50)));
  } catch {
    // Storage blocked: dismissed for this page view only.
  }
}

export function AnnouncementBanner({ announcements }: { announcements: Announcement[] }) {
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  useEffect(() => {
    // Read once after mount (localStorage is browser-only).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDismissed(readDismissed());
  }, []);
  if (dismissed === null) return null;
  const shown = announcements.filter((a) => !dismissed.includes(a.id));
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="announcements">
      {shown.map((a) => {
        const Icon = a.level === "warning" ? TriangleAlert : Info;
        return (
          <div
            key={a.id}
            role={a.level === "warning" ? "alert" : "status"}
            className={cn(
              "flex items-start gap-3 rounded-xl border px-4 py-3",
              a.level === "warning" ? "border-foreground bg-surface" : "border-line bg-surface",
            )}
            data-testid="announcement"
          >
            <Icon className="mt-0.5 size-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className="m-0 text-[15px] font-semibold">{a.title}</p>
              <p className="m-0 text-sm break-words whitespace-pre-wrap">{a.body}</p>
              <p className="m-0 text-xs text-fg-muted">From Metalira</p>
            </div>
            <button
              type="button"
              aria-label={`Dismiss: ${a.title}`}
              className="-m-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-background"
              onClick={() => {
                const next = [...dismissed, a.id];
                writeDismissed(next);
                setDismissed(next);
              }}
            >
              <X className="size-[18px]" strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
