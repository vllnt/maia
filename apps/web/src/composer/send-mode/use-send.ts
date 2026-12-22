"use client";

import { useCallback } from "react";

import { useCommand } from "../../host";
import type { SteerPreview } from "../commands";

/** The three commands a composer sends, and what they say together. */
export const useSend = () => {
  const queue = useCommand<unknown>();
  const previewing = useCommand<SteerPreview>();
  const confirming = useCommand<unknown>();
  const states = [queue.state, previewing.state, confirming.state];
  const clear = useCallback(() => {
    queue.reset();
    previewing.reset();
    confirming.reset();
  }, [confirming, previewing, queue]);
  return {
    busy: states.some((state) => state.status === "running"),
    clear,
    confirming,
    failure: states.find((state) => state.status === "failed"),
    previewing,
    queue,
  };
};
