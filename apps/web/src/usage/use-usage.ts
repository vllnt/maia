"use client";

import { useMemo } from "react";

import { Stream } from "effect";

import { useFollowed } from "../host";

import { displayUsage, type UsageDisplay } from "./display";
import { readUsage } from "./usage";

/** How long the sidebar waits after an answer before it reads the usage again. */
export const USAGE_EVERY = "60 seconds";

const NO_USAGE: readonly UsageDisplay[] = [];

/**
 * The usage meters the sidebar shows: the Node's `connection.usage.show`
 * answers, read again every minute and whenever the page regains focus. A
 * read the Node refuses or does not answer shows nothing, and a failed
 * refresh keeps what the sidebar already shows.
 */
export const useUsage = (): readonly UsageDisplay[] => {
  // The page connects in the browser, so this never runs without a window.
  const wake = useMemo(() => Stream.fromEventListener(window, "focus"), []);
  const { state } = useFollowed(readUsage, "offline", {
    every: USAGE_EVERY,
    wake,
  });
  return useMemo(
    () => (state.status === "ready" ? displayUsage(state.value) : NO_USAGE),
    [state],
  );
};
