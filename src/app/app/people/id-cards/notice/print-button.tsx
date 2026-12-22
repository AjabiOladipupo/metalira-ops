"use client";

import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

export function PrintButton() {
  return (
    <Button type="button" onClick={() => window.print()} className="h-11 rounded-lg px-5 print:hidden">
      <Printer strokeWidth={1.75} aria-hidden />
      Print
    </Button>
  );
}
