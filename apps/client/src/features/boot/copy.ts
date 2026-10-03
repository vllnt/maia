import type { BootState } from "@maiaos/client-core/boot";

/** The boot screen's one line, in plain words. */
export const bootLine = (state: BootState): string => {
  if (state.phase === "stopped") {
    if (state.reason === "readiness_timeout")
      return "Maia is taking too long to start.";
    // The renderer could not ask the Desktop app at all; the Node may be fine.
    if (state.reason === "host_unreachable")
      return "This window can’t reach the Maia app, so it can’t tell whether Maia is running.";
    return "Maia isn’t running.";
  }
  return state.phase === "waiting" ? "Starting Maia…" : "Connecting to Maia…";
};
