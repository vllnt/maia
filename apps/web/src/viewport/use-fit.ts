"use client";

import { type RefObject, useEffect, useRef } from "react";

import { followFit } from "./fit";

/**
 * The ref of a full-window frame that holds the visible height while an
 * on-screen keyboard covers part of the window (`fit.ts`). The frame takes
 * the height in the same task as the viewport change, before the next
 * paint, and reads layout on a viewport change, never while it renders.
 */
export const useFitFrame = <
  TFrame extends HTMLElement,
>(): RefObject<null | TFrame> => {
  const frame = useRef<TFrame>(null);
  useEffect(() => {
    const element = frame.current;
    return element === null ? undefined : followFit(window, element);
  }, []);
  return frame;
};
