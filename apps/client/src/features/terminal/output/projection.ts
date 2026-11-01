import type {
  LiveTerminalControllerAcquireResult,
  TerminalEvent,
} from "../client/index.ts";

type TerminalGapEvent = Extract<TerminalEvent, { readonly type: "gap" }>;

export const terminalGapRecoveryGuidance =
  "A durable terminal event gap was detected. In-app resync is not active, so input is disabled. Inspect the terminal with `maia terminal show` and `maia terminal read`; start a new terminal if continued interaction is required.";

export const terminalPrunedHistoryGuidance =
  "The Node pruned terminal events this pane had not yet read. Reload the terminal to open a fresh view of the history the Node still holds.";

export const terminalOutputGapGuidance =
  "The Node dropped output this pane had not yet rendered. Reload the terminal to open a fresh view of the output the Node still holds.";

/** True when the Node dropped output between the cursor and its first chunk. */
export const hasTerminalReadGap = (read: { readonly gap?: unknown }): boolean =>
  read.gap !== undefined;

export const acquiredTerminalRevision = (
  result: LiveTerminalControllerAcquireResult,
): string | undefined =>
  result.outcome === "acknowledged"
    ? result.receipt.terminalRevision
    : undefined;

export const findTerminalEventGap = (
  events: readonly TerminalEvent[],
): TerminalGapEvent | undefined =>
  events.find(
    (event): event is TerminalGapEvent =>
      "type" in event && event.type === "gap",
  );

export const cursorStateAfterTerminalEventGap = (input: {
  readonly chunkCursor: string;
  readonly event: TerminalGapEvent;
  readonly eventCursor: string;
}) => ({
  chunkCursor: input.chunkCursor,
  eventCursor: input.eventCursor,
  recovery: "resync-unavailable" as const,
});
