"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

/**
 * A project's one "Edit" action (slice PJ.S): its details, the people on it and the work it
 * counts, in a side panel, so the page itself stays tasks and stages.
 */
export function EditSheet({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4"
          data-testid="project-edit"
        >
          Edit
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        data-testid="project-edit-sheet"
      >
        <SheetHeader className="border-b border-line px-5 py-4 pr-14">
          <SheetTitle className="font-display text-lg font-semibold">{title}</SheetTitle>
          <SheetDescription className="text-sm text-fg-muted">{description}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-8 px-5 py-5">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
