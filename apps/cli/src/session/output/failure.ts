import type { SessionEventsListResult } from "@maiaos/sdk";

import { cell, formatRows } from "../../command-line/emit/index.js";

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

type Compaction = Extract<SessionEvent, { eventType: "turn.compacted" }>;

/** The context's tokens around a compaction, as far as the executor reported them. */
const compactionTokens = (before?: number, after?: number): string => {
  if (before === undefined)
    return after === undefined ? "" : `${String(after)} tokens after`;
  return after === undefined
    ? `${String(before)} tokens before`
    : `${String(before)} -> ${String(after)} tokens`;
};

/** A compaction's trigger and the context's tokens before and after. */
const compactionDetail = ({ payload }: Compaction): string => {
  const tokens = compactionTokens(payload.tokensBefore, payload.tokensAfter);
  return `\t${payload.trigger}${tokens === "" ? "" : `\t${tokens}`}`;
};

const eventDetail = (event: SessionEvent): string => {
  if (event.eventType === "turn.compacted") return compactionDetail(event);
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

/**
 * A table of events. A failure event adds its reason and failure; a
 * compaction adds its trigger and the context's tokens before and after.
 */
export const formatSessionEvents = (items: readonly SessionEvent[]): string =>
  formatRows(
    items,
    (event) =>
      `${event.sessionCursor}\t${event.eventType}\t${event.globalCursor}${eventDetail(event)}`,
    {
      empty: "No events.",
      headers: ["CURSOR", "EVENT", "GLOBAL", "REASON", "DETAIL"],
    },
  );
