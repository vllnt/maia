import type { SessionEventsListResult } from "@maiaos/sdk";

import { formatRows } from "../../command-line/index.js";

type Failure = { readonly code: string; readonly message: string };
type SessionEvent = SessionEventsListResult["items"][number];

const isTerminalControl = (character: string): boolean => {
  const point = character.codePointAt(0) ?? 0;
  return (
    point <= 31 ||
    (point >= 127 && point <= 159) ||
    point === 8232 ||
    point === 8233
  );
};

/** A failure's code and message on one terminal-safe line. */
export const formatFailureCell = (failure: Failure): string =>
  `${failure.code}: ${Array.from(failure.message, (character) =>
    isTerminalControl(character) ? "�" : character,
  ).join("")}`;

/**
 * Why a Session or turn failed, or gave up on a turn whose outcome stays
 * unknown, on its own line after its state.
 */
export const formatFailure = (
  failure?: Failure,
  state: "failed" | "outcome-unknown" = "failed",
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
  return `\t${payload.reason}${failure === undefined ? "" : `\t${formatFailureCell(failure)}`}`;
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
