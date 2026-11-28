import type { ConversationMessage } from "../..";

/** The space above a message, named after what the reference measures. */
export type Gap =
  "child" | "child-first" | "none" | "paragraph" | "turn" | "turn-user";

/** How a child row's elbow reaches the row: from the paragraph above, from the row above, or not at all. */
export type Connector = "join" | "none" | "start" | "tail";

export type FlowItem = {
  readonly connector: Connector;
  readonly gap: Gap;
  readonly message: ConversationMessage;
};

/** How far above the latest message the person scrolls before "Jump to latest" appears, in px. */
export const AWAY_PX = 64;

const gapAfter = (
  message: ConversationMessage,
  before: ConversationMessage,
): Gap => {
  if (message.kind === "child-session")
    return before.kind === "child-session" ? "child" : "child-first";
  if (message.kind === "receipt") return "turn";
  if (message.kind === "assistant" || message.kind === "tool") {
    if (before.kind === "person") return "turn";
    return before.kind === "assistant" || before.kind === "tool"
      ? "paragraph"
      : "turn-user";
  }
  return before.kind === "person" ? "paragraph" : "turn-user";
};

const connectorOf = (
  message: ConversationMessage,
  before: ConversationMessage | undefined,
): Connector => {
  if (message.kind !== "child-session") return "none";
  if (before?.kind === "child-session") return "join";
  return before?.kind === "assistant" ? "start" : "tail";
};

/** Pairs each message with the gap above it and the connector it draws. */
export const flowOf = (
  messages: readonly ConversationMessage[],
): readonly FlowItem[] =>
  messages.map((message, index) => {
    const before = messages[index - 1];
    return {
      connector: connectorOf(message, before),
      gap: before === undefined ? "none" : gapAfter(message, before),
      message,
    };
  });

/**
 * Whether the person has scrolled up from the latest message. The transcript
 * scrolls in reverse, so `scrollTop` is 0 at the latest and negative above it.
 */
export const isAway = (scrollTop: number): boolean => scrollTop < -AWAY_PX;
