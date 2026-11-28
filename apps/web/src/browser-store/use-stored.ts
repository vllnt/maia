"use client";

import { useSyncExternalStore } from "react";

import { constUndefined, constVoid } from "effect/Function";

import { readKey, runInBrowser } from "./browser-store";

/** The page changes a stored value through its own writes alone, which keep their own state: nothing to follow. */
const subscribe = () => constVoid;

/**
 * A stored text as the page renders it: none in the server render and while
 * the page hydrates, this browser's value from then on. No effect sets it.
 */
export const useStoredText = (key: string): string | undefined =>
  useSyncExternalStore<string | undefined>(
    subscribe,
    () => runInBrowser(readKey(key)),
    constUndefined,
  );
