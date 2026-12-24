import type { ConversationMessage } from "../..";
import type { SendOutcome } from "../../frame";

export type { SendMode } from "../..";
// The frame's store and source carry these, so they live there, below the conversation.
export type { SendOptions, SendOutcome, WriteOutcome } from "../../frame";

/**
 * A message this page sent, until the transcript holds it. `seen` counts the
 * person's messages with the same text the transcript held when it went out,
 * so the bubble leaves once one more arrives, and never shows twice.
 */
export type Outgoing = {
  /** A background start holds the composer until it settles. */
  readonly background?: true;
  /** The person typed in the composer after this bubble's text went back in it. */
  readonly edited?: true;
  readonly id: string;
  /** A refused one's text went back in the composer. */
  readonly restored?: true;
  readonly retry?: () => void;
  readonly seen: number;
  /** `resuming`: the Node took it and resumes the Session, which runs it next. */
  readonly status: "accepted" | "failed" | "resuming" | "sending";
  readonly text: string;
  readonly turnId?: string;
  /** The client gave up waiting: the Node may still have taken it. */
  readonly unanswered?: true;
  readonly why?: string;
};

/** The person's messages with this text in a transcript. */
export const countOf = (
  messages: readonly ConversationMessage[],
  text: string,
): number =>
  messages.filter(
    (message) => message.kind === "person" && message.text === text,
  ).length;

/** A new bubble for a message going out now. */
export const outgoingOf = (
  id: string,
  text: string,
  messages: readonly ConversationMessage[],
): Outgoing => ({ id, seen: countOf(messages, text), status: "sending", text });

/**
 * A bubble after the Node's answer: a queued message leaves it (the queue
 * lists it), any other stays until the transcript holds it, and one that
 * waits for its Session to resume says so.
 */
export const settledOf = (
  outgoing: Outgoing,
  outcome: SendOutcome,
  restored = false,
): Outgoing | undefined => {
  if (outgoing.background === true) return undefined;
  const {
    edited: _typed,
    restored: _before,
    retry: _done,
    unanswered: _then,
    why: _gone,
    ...rest
  } = outgoing;
  if (outcome.status === "failed")
    return {
      ...rest,
      ...(restored ? { restored } : {}),
      retry: outcome.retry,
      status: "failed",
      ...(outcome.unanswered === true ? { unanswered: true } : {}),
      why: outcome.text,
    };
  if (outcome.delivery === "queued") return undefined;
  return {
    ...rest,
    status: outcome.delivery === "resuming" ? "resuming" : "accepted",
    ...(outcome.turnId === undefined ? {} : { turnId: outcome.turnId }),
  };
};

/**
 * Whether the transcript now holds the message: one more of its text than
 * when it went out. That holds for an accepted message and for one the client
 * gave up on (`unanswered`) that the Node took after all. A refusal never
 * arrives, so its Retry stays.
 */
const arrived = (
  outgoing: Outgoing,
  messages: readonly ConversationMessage[],
): boolean =>
  (outgoing.status === "accepted" ||
    outgoing.status === "resuming" ||
    (outgoing.status === "failed" && outgoing.unanswered === true)) &&
  countOf(messages, outgoing.text) > outgoing.seen;

/**
 * The bubbles of unanswered sends that the transcript now holds, whose text
 * went back in the composer and which the person has not typed in since:
 * that copy is a leftover, to clear. Text typed again is the person's, even
 * when it reads the same.
 */
export const landedOf = (
  outbox: readonly Outgoing[],
  messages: readonly ConversationMessage[],
): readonly Outgoing[] =>
  outbox.filter(
    (outgoing) =>
      outgoing.status === "failed" &&
      outgoing.restored === true &&
      outgoing.edited !== true &&
      arrived(outgoing, messages),
  );

/**
 * The bubbles once the person types in the composer: from then on they own
 * the text that went back in the field. The same list comes back when none
 * changes.
 */
export const editedOf = (outbox: readonly Outgoing[]): readonly Outgoing[] => {
  const untouched = ({ edited, restored }: Outgoing) =>
    restored === true && edited !== true;
  return outbox.some(untouched)
    ? outbox.map((outgoing): Outgoing =>
        untouched(outgoing) ? { ...outgoing, edited: true } : outgoing,
      )
    : outbox;
};

/**
 * The queue without the exact turns a pending bubble already shows as resuming.
 */
export const unshadowed = <TQueued extends { readonly id: string }>(
  queue: readonly TQueued[],
  outbox: readonly Outgoing[],
): readonly TQueued[] =>
  queue.filter(
    ({ id }) =>
      !outbox.some(
        (outgoing) => outgoing.status === "resuming" && outgoing.turnId === id,
      ),
  );

/** The bubbles still to show beside a transcript: an accepted one leaves once the transcript holds it. */
export const pendingOf = (
  outbox: readonly Outgoing[],
  messages: readonly ConversationMessage[],
): readonly Outgoing[] =>
  outbox.filter(
    (outgoing) => outgoing.background !== true && !arrived(outgoing, messages),
  );

/** The transcript with the bubbles it does not hold yet after it: sending, refused, or sent and on its way. */
export const withOutbox = (
  messages: readonly ConversationMessage[],
  outbox: readonly Outgoing[],
): readonly ConversationMessage[] => [
  ...messages,
  ...pendingOf(outbox, messages).map(
    ({ id, restored, status, text, unanswered, why }): ConversationMessage => ({
      ...(status === "accepted"
        ? {}
        : {
            delivery:
              status === "failed"
                ? {
                    ...(restored === true ? { restored } : {}),
                    status: "failed",
                    text: why ?? "",
                    ...(unanswered === true ? { unanswered } : {}),
                  }
                : { status },
          }),
      id,
      kind: "person",
      text,
    }),
  ),
];

/**
 * The composer's text once the Node answered a send of `sent`: an accepted
 * send clears it unless the person already typed something else, and a
 * refused one puts the text back if the person emptied the field meanwhile.
 */
export const draftAfter = (
  draft: string,
  sent: string,
  outcome: Pick<SendOutcome, "status">,
): string => {
  if (outcome.status === "accepted") return draft.trim() === sent ? "" : draft;
  return draft.trim() === "" ? sent : draft;
};

/** Whether a refused send leaves its text in the composer: the field held it, or was empty and gets it back. */
export const restoresDraft = (
  draft: string,
  sent: string,
  outcome: Pick<SendOutcome, "status">,
): boolean =>
  outcome.status === "failed" &&
  draftAfter(draft, sent, outcome).trim() === sent.trim();

/** A send is still on its way, so further composer actions wait. */
export const isSending = (outbox: readonly Outgoing[]): boolean =>
  outbox.some((outgoing) => outgoing.status === "sending");
