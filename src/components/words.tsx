"use client";

import { createContext, useContext, useMemo } from "react";

import { labelInWords } from "@/lib/label-words";
import { DEFAULT_WORDS, sayWith, type CompanyWords, type Say } from "@/lib/words";

/**
 * Slice 12.5: the company's own words for client components. The server sets them inside each
 * page's Suspense boundary (RouteGate, the shell's slots, the worker app's pages), so they arrive
 * with the page's own data and follow the company it shows. With no provider a component says the
 * app's own words.
 */
const Words = createContext<CompanyWords>(DEFAULT_WORDS);

export function WordsProvider({
  words,
  children,
}: {
  words: CompanyWords;
  children: React.ReactNode;
}) {
  return <Words value={words}>{children}</Words>;
}

export function useWords(): CompanyWords {
  return useContext(Words);
}

/** One of the shared labels (src/lib/label-words.ts) in the company's words. */
export function InWords({ text }: { text: string }) {
  return <>{labelInWords(text, useSay())}</>;
}

/** `say` in the company's words (src/lib/words.ts). */
export function useSay(): Say {
  const words = useWords();
  return useMemo(() => sayWith(words), [words]);
}
