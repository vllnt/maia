"use client";

import { useMemo } from "react";

import { useFollowed, windowFocus } from "../host";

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
  const { state } = useFollowed(readUsage, "offline", {
    every: USAGE_EVERY,
    wake: windowFocus,
  });
  return useMemo(
    () => (state.status === "ready" ? displayUsage(state.value) : NO_USAGE),
    [state],
  );
};
