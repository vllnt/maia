import type { SessionEventsListResult } from "@maiaos/sdk";

import { cell, formatRows } from "../../command-line/index.js";

type Failure = { readonly code: string; readonly message: string };
type SessionEvent = SessionEventsListResult["items"][number];

/** A failure's code and message on one terminal-safe line. */
export const formatFailureCell = (failure: Failure): string =>
  cell(`${failure.code}: ${failure.message}`);

/**
 * Why a Session or turn failed, gave up on a turn whose outcome stays
 * unknown, or stopped retrying its recovery, on its own line after its state.
 */
export const formatFailure = (
  failure?: Failure,
  state: "failed" | "outcome-unknown" | "recovering" = "failed",
): string =>
  failure === undefined ? "" : `${state}: ${formatFailureCell(failure)}\n`;

const eventFailure = (event: SessionEvent): string => {
  const { eventType, payload } = event;
  if (
    (eventType !== "session.runtime.failed" && eventType !== "turn.failed") ||
    !("reason" in payload) ||
    typeof payload.reason !== "string"
  )
    return "";
  const failure = "failure" in payload ? payload.failure : undefined;
  return `\t${cell(payload.reason)}${failure === undefined ? "" : `\t${formatFailureCell(failure)}`}`;
};

/** A table of events; a failure event adds its reason and detail. */
export const formatSessionEvents = (items: readonly SessionEvent[]): string =>
  formatRows(
    items,
    (event) =>
      `${event.sessionCursor}\t${event.eventType}\t${event.globalCursor}${eventFailure(event)}`,
    {
      empty: "No events.",
      headers: ["CURSOR", "EVENT", "GLOBAL", "REASON", "FAILURE"],
    },
  );
