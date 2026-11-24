import type { SessionHistoryMessage } from "@maiaos/sdk";

/** A run of a message's text: plain, or inline code that shows in a pill. */
export type Segment = { readonly code: boolean; readonly text: string };

/** A block of a message body: a paragraph of segments, or a fenced block of code. */
export type Block =
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "text"; readonly segments: readonly Segment[] };

/** Splits at fenced code; the captured code sits at each odd index. */
const FENCE_SPLIT = /```[^\n]*\n([\s\S]*?)```/u;

/** Splits at inline code; the captured span, backticks included, sits at each odd index. */
const INLINE_SPLIT = /(`[^`\n]+`)/u;

/** One stretch of text as plain and inline-code segments, in order. */
const segmentsOf = (text: string): readonly Segment[] =>
  text.split(INLINE_SPLIT).flatMap((part, index): readonly Segment[] => {
    if (part === "") return [];
    return index % 2 === 1
      ? [{ code: true, text: part.slice(1, -1) }]
      : [{ code: false, text: part }];
  });

/**
 * A message body as blocks: fenced code stays a block of its own, and the
 * text between splits into plain and inline-code segments.
 */
export const parseBody = (text: string): readonly Block[] =>
  text.split(FENCE_SPLIT).flatMap((part, index): readonly Block[] => {
    if (index % 2 === 1)
      return [{ kind: "code", text: part.replace(/\n$/u, "") }];
    return part.trim() === ""
      ? []
      : [{ kind: "text", segments: segmentsOf(part) }];
  });

/** The messages of one turn: a person's message and what answered it. */
export type TurnGroup = {
  readonly id: string;
  readonly messages: readonly SessionHistoryMessage[];
};

/**
 * Groups a transcript into turns. A turn opens at each message from the
 * person; messages before the first one form a turn of their own.
 */
export const turnsOf = (
  messages: readonly SessionHistoryMessage[],
): readonly TurnGroup[] =>
  messages.reduce<readonly TurnGroup[]>((turns, message) => {
    const open = turns.at(-1);
    if (open === undefined || message.role === "user")
      return [
        ...turns,
        { id: `turn-${String(message.index)}`, messages: [message] },
      ];
    return [
      ...turns.slice(0, -1),
      { ...open, messages: [...open.messages, message] },
    ];
  }, []);

/** Who a message is from: a name, and the harness it came through when the record says. */
export type Speaker = { readonly name: string; readonly via?: string };

/**
 * The speaker of a message. The person is "You". The assistant answers
 * through the Session's executor, so `via` names its kind; a tool message takes
 * its tool's name. The history carries no host, so no host shows.
 */
export const speakerOf = (
  { role, toolName }: SessionHistoryMessage,
  executorKind?: string,
): Speaker => {
  if (role === "user") return { name: "You" };
  if (role === "tool") return { name: toolName ?? "tool" };
  return executorKind === undefined
    ? { name: "Assistant" }
    : { name: "Assistant", via: executorKind };
};

/** The letter in a speaker's avatar. */
export const initialOf = ({ name }: Speaker): string =>
  name.charAt(0).toUpperCase();
