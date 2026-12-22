"use client";

import { Search } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSay } from "@/components/words";

/** The site filter and the search. They say the company's own words: render under WordsProvider. */
export function TopBarFilters() {
  const say = useSay();
  return (
    <>
      <div className="hidden md:block">
        <Select defaultValue="all">
          <SelectTrigger aria-label={say("{Site}")} className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{say("All {sites}")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <label className="order-last flex h-10 min-w-0 basis-full items-center gap-2 rounded-lg bg-surface px-3 text-fg-muted md:order-none md:grow md:basis-60">
        <Search strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
        <span className="sr-only">Search</span>
        <input
          type="search"
          placeholder={say("Search {workers}, {sites}, invoices")}
          className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-fg-muted"
        />
      </label>
    </>
  );
}
