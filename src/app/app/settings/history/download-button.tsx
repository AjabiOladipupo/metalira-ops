"use client";

import { Download } from "lucide-react";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";

/** Downloads the filtered history. A refusal, such as the 5 an hour, is said beside the button. */
export function DownloadHistoryButton({ href }: { href: string }) {
  const [pending, start] = useTransition();
  const [said, setSaid] = useState("");
  return (
    <div className="flex flex-col items-start gap-1.5 lg:items-end">
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setSaid("");
            try {
              const response = await fetch(href, { method: "POST" });
              if (!response.ok) {
                setSaid(await response.text());
                return;
              }
              const name = /filename="([^"]+)"/.exec(
                response.headers.get("content-disposition") ?? "",
              )?.[1];
              const count = Number(response.headers.get("x-export-count") ?? "0");
              const url = URL.createObjectURL(await response.blob());
              const link = document.createElement("a");
              link.href = url;
              link.download = name ?? "change-history.csv";
              document.body.append(link);
              link.click();
              link.remove();
              URL.revokeObjectURL(url);
              setSaid(
                `Downloaded ${count.toLocaleString("en-NG")} ${count === 1 ? "line" : "lines"}.`,
              );
            } catch {
              setSaid("The file couldn't be made. Try again in a minute.");
            }
          })
        }
      >
        <Download strokeWidth={1.75} aria-hidden className="size-4" />
        {pending ? "Making the file…" : "Download CSV"}
      </Button>
      <p role="status" className="m-0 text-sm text-fg-muted empty:hidden">
        {said}
      </p>
    </div>
  );
}
