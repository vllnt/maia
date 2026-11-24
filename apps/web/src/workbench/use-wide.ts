"use client";

import { useSyncExternalStore } from "react";

/** Tailwind's `lg` breakpoint: from here the panes sit side by side. */
const WIDE = "(min-width: 1024px)";

const subscribe = (notify: () => void) => {
  const list = window.matchMedia(WIDE);
  list.addEventListener("change", notify);
  return () => {
    list.removeEventListener("change", notify);
  };
};

const current = () => window.matchMedia(WIDE).matches;

const narrow = () => false;

/** True while the window is `lg` wide or wider; the server render says false. */
export const useWide = (): boolean =>
  useSyncExternalStore(subscribe, current, narrow);
