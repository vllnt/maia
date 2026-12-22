import type { ConversationMessage } from "../../..";
import { foldable, GROUP_MIN, type ToolStep } from "../step";

/** The space above a message, named after what the reference measures. */
export type Gap =
  "child" | "child-first" | "none" | "paragraph" | "turn" | "turn-user";

/** How a child row's elbow reaches the row: from the paragraph above, from the row above, or not at all. */
export type Connector = "join" | "none" | "start" | "tail";

export type FlowItem = {
  readonly connector: Connector;
  readonly gap: Gap;
  readonly message: ConversationMessage;
  /** Three or more succeeded steps of one turn, shown as one "N steps" row; `message` is the first. */
  readonly steps?: readonly ToolStep[];
};

export type FlowOptions = {
  /** Whether a tool's output holds an HTML preview, which keeps its step on a row of its own. */
  readonly previews: (text: string) => boolean;
  /** The turn still runs: the steps after its last other message stay open. */
  readonly working: boolean;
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
  if (message.kind === "tool" && before.kind === "tool") return "none";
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

/** The message as a step that may fold; none for anything else. */
const stepOf = (
  message: ConversationMessage,
  previews: FlowOptions["previews"],
): ToolStep | undefined =>
  message.kind === "tool" && foldable(message, previews) ? message : undefined;

/** Consecutive items, with the foldable steps of one turn among them; `steps` is empty for any other item. */
type Part = { readonly items: FlowItem[]; readonly steps: ToolStep[] };

const NO_OPTIONS: FlowOptions = { previews: () => false, working: false };

/** Where the open tail of a running turn starts: after its last message that is not a step. */
const tailOf = (
  messages: readonly ConversationMessage[],
  working: boolean,
): number => {
  if (!working) return messages.length;
  const last = messages.findLastIndex((message) => message.kind !== "tool");
  return last + 1;
};

/**
 * Pairs each message with the gap above it and the connector it draws, and
 * folds three or more succeeded steps of one turn into one item. A failed
 * or unknown step, an approval or any other message ends a run, and the
 * steps of a turn that still runs stay open.
 */
export const flowOf = (
  messages: readonly ConversationMessage[],
  { previews, working }: FlowOptions = NO_OPTIONS,
): readonly FlowItem[] => {
  const tail = tailOf(messages, working);
  const parts = messages.reduce<Part[]>((all, message, index) => {
    const before = messages[index - 1];
    const item: FlowItem = {
      connector: connectorOf(message, before),
      gap: before === undefined ? "none" : gapAfter(message, before),
      message,
    };
    const step = index < tail ? stepOf(message, previews) : undefined;
    const last = all.at(-1);
    if (step?.turnId !== undefined && last?.steps[0]?.turnId === step.turnId) {
      last.items.push(item);
      last.steps.push(step);
    } else all.push({ items: [item], steps: step === undefined ? [] : [step] });
    return all;
  }, []);
  return parts.flatMap(({ items, steps }) => {
    const [first] = items;
    return steps.length >= GROUP_MIN && first !== undefined
      ? [{ ...first, steps }]
      : items;
  });
};

/**
 * Whether the person has scrolled up from the latest message. The transcript
 * scrolls in reverse, so `scrollTop` is 0 at the latest and negative above it.
 */
export const isAway = (scrollTop: number): boolean => scrollTop < -AWAY_PX;
