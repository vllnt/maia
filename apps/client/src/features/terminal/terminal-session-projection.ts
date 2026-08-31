import type {
  LiveTerminalControllerAcquireResult,
  TerminalEvent,
} from "./terminal-client-port.ts";

type TerminalGapEvent = Extract<TerminalEvent, { readonly type: "gap" }>;

export const terminalGapRecoveryGuidance =
  "A durable terminal event gap was detected. In-app resync is not active, so input is disabled. Inspect the terminal with `maia terminal show` and `maia terminal read`; start a new terminal if continued interaction is required.";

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
