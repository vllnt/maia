import { codeBlocksOf } from "@maiaos/client-core/markdown";

import type { ConversationMessage, ForkPoint } from "../../..";

export type ActionId =
  | "copy"
  | "copy-code"
  | "copy-prompt"
  | "edit"
  | "fork"
  | "permalink"
  | "retry";

/** One action of a message: its label, where a fork it starts begins and, while it cannot run, why. */
export type MessageAction = {
  readonly id: ActionId;
  readonly label: string;
  /** Absent: the action runs. Present: it shows disabled and says what is missing. */
  readonly missing?: string;
  /** Where Fork and Retry start a new Session, and the turn Edit sends again with the person's new text. */
  readonly point?: ForkPoint;
};

/** The messages an action bar sits on: what a person or an Agent wrote. */
export type TextMessage = Extract<
  ConversationMessage,
  { readonly kind: "assistant" | "person" }
>;

/** What the conversation can do beyond copying: absent leaves the action out or disabled. */
export type ActionReach = {
  /** Starts a new Session at a turn (`session.fork.preview`, then `.confirm`). */
  readonly fork: boolean;
};

/** Why Fork, Retry or Edit is off, in the person's words. */
export const MISSING = {
  cut: "The page holds part of this message alone, so it can't edit it. Retry on its reply sends it whole.",
  offline:
    "Forking, retrying and editing need this page's connection to the Node.",
  steer:
    "This message went into a running turn. Edit the message that started the turn.",
  unnamed:
    "The Node can't name this message's turn, so no new Session can start from it.",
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

/**
 * The Maia turn a message belongs to: its own, or, for a reply that names
 * none (Claude Code names the person's message alone), the turn of the
 * nearest person's message above that names one, past any steer. A person's
 * message that names none (a steer, or one from before Maia) has none.
 */
export const turnOf = (
  messages: readonly ConversationMessage[],
  index: number,
): string | undefined => {
  const message = messages[index];
  if (message === undefined || !isText(message)) return undefined;
  if (message.turnId !== undefined || message.kind === "person")
    return message.turnId;
  return messages
    .slice(0, index)
    .findLast(
      (above): above is Extract<TextMessage, { kind: "person" }> =>
        above.kind === "person" && above.turnId !== undefined,
    )?.turnId;
};

/** An action that starts a new Session at `point`, or says why it cannot. */
const started = (
  action: Pick<MessageAction, "id" | "label">,
  reach: ActionReach,
  point: ForkPoint | undefined,
): MessageAction => {
  if (!reach.fork) return { ...action, missing: MISSING.offline };
  return point === undefined
    ? { ...action, missing: MISSING.unnamed }
    : { ...action, point };
};

/**
 * Why Edit cannot replace its turn's prompt with this person's message: the Node
 * cut its text short, or an earlier message started its turn, so it went
 * into the running turn as a steer (Codex names a steer's turn).
 */
const editBlock = (
  messages: readonly ConversationMessage[],
  index: number,
): string | undefined => {
  const message = messages[index];
  if (message?.kind !== "person") return undefined;
  if (message.truncated === true) return MISSING.cut;
  const { turnId } = message;
  const steered =
    turnId !== undefined &&
    messages
      .slice(0, index)
      .some((above) => above.kind === "person" && above.turnId === turnId);
  return steered ? MISSING.steer : undefined;
};

/** Fork at the message's turn, then Retry of a reply's turn or Edit of a person's prompt. */
const turnActions = (
  messages: readonly ConversationMessage[],
  index: number,
  reach: ActionReach,
): readonly MessageAction[] => {
  const turnId = turnOf(messages, index);
  const at = turnId === undefined ? undefined : { turnId };
  const fork = started({ id: "fork", label: "Fork from here" }, reach, at);
  if (messages[index]?.kind !== "person") {
    const again = at === undefined ? undefined : { ...at, rerun: {} };
    return [fork, started({ id: "retry", label: "Retry" }, reach, again)];
  }
  const edit = { id: "edit", label: "Edit and send again" } as const;
  const blocked = editBlock(messages, index);
  return [
    fork,
    blocked === undefined
      ? started(edit, reach, at)
      : { ...edit, missing: blocked },
  ];
};

/**
 * The actions of one message, in the bar's order. Copying always works; a
 * reply adds its prompt and, when it holds code, the code. Fork, and Retry
 * on a reply or Edit on a person's message, start a new Session at the
 * message's turn when the Node names it.
 */
export const actionsOf = (
  messages: readonly ConversationMessage[],
  index: number,
  reach: ActionReach,
): readonly MessageAction[] => {
  const message = messages[index];
  if (message === undefined || !isText(message)) return [];
  const prompt =
    message.kind === "assistant" ? promptOf(messages, index) : undefined;
  return [
    { id: "copy", label: "Copy message" },
    ...(prompt === undefined
      ? []
      : [{ id: "copy-prompt" as const, label: "Copy prompt" }]),
    ...(codeBlocksOf(message.text).length === 0
      ? []
      : [{ id: "copy-code" as const, label: "Copy code" }]),
    { id: "permalink", label: "Copy link to message" },
    ...turnActions(messages, index, reach),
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
