"use client";

import { useSyncExternalStore } from "react";

/** Below Tailwind's `md`, the phone frame (`frameModeOf`): pickers open a bottom drawer, and popovers cover the page. */
const COMPACT = "(max-width: 767px)";

const subscribe = (notify: () => void) => {
  const list = window.matchMedia(COMPACT);
  list.addEventListener("change", notify);
  return () => {
    list.removeEventListener("change", notify);
  };
};

const current = () => window.matchMedia(COMPACT).matches;

const wide = () => false;

/** True on a phone-width window; the server render says false. */
export const useCompact = (): boolean =>
  useSyncExternalStore(subscribe, current, wide);
