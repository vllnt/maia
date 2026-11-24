"use client";

import { useCallback, useState } from "react";

import { useWide } from "./use-wide";

/**
 * Whether the right pane is open. It opens with a wide window and shuts with a
 * narrow one, until a person toggles it; their choice then stands. Choosing a
 * Session in the pane shuts it on a narrow screen, where it covers the page,
 * and leaves it open beside the centre on a wide one.
 */
export const usePane = () => {
  const wide = useWide();
  const [choice, setChoice] = useState<boolean | undefined>();
  const open = choice ?? wide;
  const toggle = useCallback(() => {
    setChoice(!open);
  }, [open]);
  const close = useCallback(() => {
    setChoice(false);
  }, []);
  const pick = useCallback(() => {
    if (!wide) setChoice(false);
  }, [wide]);
  return { close, open, pick, toggle };
};
