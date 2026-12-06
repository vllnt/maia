"use client";

import { useEffect, useState } from "react";

import { followFit } from "./fit";

/**
 * The height in CSS px a full-window frame holds while an on-screen keyboard
 * covers part of the window (`fit.ts`), or `undefined` to keep its CSS
 * height. It reads the window when the visual viewport changes, never while
 * the frame renders, so a render forces no layout.
 */
export const useFitHeight = (): number | undefined => {
  const [height, setHeight] = useState<number>();
  useEffect(() => followFit(window, setHeight), []);
  return height;
};
