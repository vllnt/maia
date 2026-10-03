import type { BootState } from "@maiaos/client-core/boot";

/** The boot screen's one line, in plain words. */
export const bootLine = (state: BootState): string => {
  if (state.phase === "stopped")
    return state.reason === "readiness_timeout"
      ? "Maia is taking too long to start."
      : "Maia isn’t running.";
  return state.phase === "waiting" ? "Starting Maia…" : "Connecting to Maia…";
};
