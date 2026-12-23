"use client";

import { createContext, use } from "react";

/**
 * Whether the tab this is drawn in is the open one (slice 13.5). A closed tab stays on the page so its
 * forms keep what was typed; anything that must not wait there, such as a number someone chose to show,
 * reads this and lets go. True outside the tabs.
 */
export const PanelOpen = createContext(true);

export function usePanelOpen(): boolean {
  return use(PanelOpen);
}
