"use client";

import { Search } from "lucide-react";
import Form from "next/form";
import { usePathname, useSearchParams } from "next/navigation";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSay } from "@/components/words";
import { SEARCH_MAX_LENGTH } from "@/lib/search";

/** The site filter and the search. They say the company's own words: render under WordsProvider. */
export function TopBarFilters() {
  const say = useSay();
  // On the results page the box keeps what was searched.
  const onResults = usePathname() === "/app/search";
  const searched = useSearchParams().get("q");
  const q = onResults ? (searched ?? "") : "";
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

      <Form
        action="/app/search"
        role="search"
        className="order-last min-w-0 basis-full md:order-none md:grow md:basis-60"
      >
        <label className="flex h-10 items-center gap-2 rounded-lg bg-surface px-3 text-fg-muted focus-within:ring-2 focus-within:ring-ring">
          <Search strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
          <span className="sr-only">Search</span>
          <input
            key={q}
            type="search"
            name="q"
            defaultValue={q}
            maxLength={SEARCH_MAX_LENGTH}
            enterKeyHint="search"
            autoComplete="off"
            placeholder={say("Search {workers}, {sites}, invoices")}
            className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-fg-muted"
          />
        </label>
      </Form>
    </>
  );
}
