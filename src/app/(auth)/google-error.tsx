"use client";

import { useSearchParams } from "next/navigation";

import { FormAlert } from "@/components/form";
import { googleErrorMessage } from "@/lib/auth/google";

/** Slice GS.1: the message for a Google refusal (`?error=google_…`). Render inside <Suspense>. */
export function GoogleErrorAlert() {
  return <FormAlert message={googleErrorMessage(useSearchParams().get("error"))} />;
}
