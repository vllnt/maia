import type { ConversationMessage } from "../..";

import { codeBlocksOf } from "./blocks";

export type ActionId =
  | "copy"
  | "copy-code"
  | "copy-prompt"
  | "edit"
  | "fork"
  | "permalink"
  | "retry";

/** One action of a message: its label and, while the Node lacks it, what it needs. */
export type MessageAction = {
  readonly id: ActionId;
  readonly label: string;
  /** Absent: the action runs. Present: it shows disabled and says what is missing. */
  readonly missing?: string;
};

/** The messages an action bar sits on: what a person or an Agent wrote. */
export type TextMessage = Extract<
  ConversationMessage,
  { readonly kind: "assistant" | "person" }
>;

/** What the conversation can do beyond copying: absent leaves the action out or disabled. */
export type ActionReach = {
  /** Forks the Session from its newest completed turn (`session.fork.preview`, then `.confirm`). */
  readonly fork: boolean;
};

/** Why each action a browser cannot do yet is off, in the person's words (the turn ids it needs are gap G03). */
export const MISSING = {
  edit: "Editing a message from the browser isn't available yet.",
  fork: "Forking from this message isn't available yet; fork from the newest reply.",
  retry: "Retrying a reply from the browser isn't available yet.",
} as const;

const isText = (message: ConversationMessage): message is TextMessage =>
  message.kind === "assistant" || message.kind === "person";

/** The person's message an Agent's reply answers: the nearest one above it. */
export const promptOf = (
  messages: readonly ConversationMessage[],
  index: number,
): string | undefined =>
  messages
    .slice(0, index)
    .findLast(
      (message): message is Extract<TextMessage, { kind: "person" }> =>
        message.kind === "person",
    )?.text;

/** Whether the message is the conversation's newest reply: a fork starts there. */
const isNewestReply = (
  messages: readonly ConversationMessage[],
  index: number,
) =>
  messages[index]?.kind === "assistant" &&
  !messages.slice(index + 1).some(isText);

/**
 * The actions of one message, in the bar's order. Copying always works; a
 * reply adds its prompt and, when it holds code, the code. Fork, retry and
 * edit stay disabled with what they need until the SDK can do them; Fork on
 * the newest reply runs when the conversation can fork.
 */
export const actionsOf = (
  messages: readonly ConversationMessage[],
  index: number,
  reach: ActionReach,
): readonly MessageAction[] => {
  const message = messages[index];
  if (message === undefined || !isText(message)) return [];
  const reply = message.kind === "assistant";
  const prompt = reply ? promptOf(messages, index) : undefined;
  const forkHere = reply && reach.fork && isNewestReply(messages, index);
  return [
    { id: "copy", label: "Copy message" },
    ...(prompt === undefined
      ? []
      : [{ id: "copy-prompt" as const, label: "Copy prompt" }]),
    ...(codeBlocksOf(message.text).length === 0
      ? []
      : [{ id: "copy-code" as const, label: "Copy code" }]),
    { id: "permalink", label: "Copy link to message" },
    forkHere
      ? { id: "fork", label: "Fork from here" }
      : { id: "fork", label: "Fork from here", missing: MISSING.fork },
    reply
      ? { id: "retry", label: "Retry", missing: MISSING.retry }
      : { id: "edit", label: "Edit and send again", missing: MISSING.edit },
  ];
};

/** The text a copy action puts on the clipboard; absent for the actions that copy nothing. */
export const copiedTextOf = (
  id: ActionId,
  messages: readonly ConversationMessage[],
  index: number,
): string | undefined => {
  const message = messages[index];
  if (message === undefined || !isText(message)) return undefined;
  if (id === "copy") return message.text;
  if (id === "copy-prompt") return promptOf(messages, index);
  if (id === "copy-code") return codeBlocksOf(message.text).join("\n\n");
  return undefined;
};
