import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { fitComposedPromptWithDelivery } from "../../session/handoff/index.js";

/** A block a turn leads with and the revision of what it carries. */
export type TurnContextBlock = {
  readonly block: string;
  readonly revision: string;
};

/**
 * One thing a turn may lead with, such as the Project's instructions or the
 * Session's goal. `name` keys the revision a live conversation last received
 * from the source. `launched` is the revision the launch itself already
 * carries, which counts as received. `read` takes the received revision at the
 * start of a turn and answers the block now due, or nothing when the
 * conversation is current.
 */
export type TurnContextSource = {
  readonly launched?: string;
  readonly name: string;
  readonly read: (
    delivered?: string,
  ) => Effect.Effect<TurnContextBlock | undefined, NodeRuntimeError>;
};

/**
 * What a new live conversation has received, by source name: what its launch
 * carries. Every activation starts its own, so a new activation receives each
 * block again.
 */
export const openTurnContext = (
  sources: readonly TurnContextSource[] = [],
): Map<string, string> =>
  new Map(
    sources.flatMap(({ launched, name }) =>
      launched === undefined ? [] : [[name, launched] as const],
    ),
  );

/**
 * Returns a live conversation to what its launch carries, after the executor
 * compacted its context: every other block is due again on the next turn.
 */
export const reopenTurnContext = (
  delivered: Map<string, string>,
  sources: readonly TurnContextSource[] = [],
): void => {
  delivered.clear();
  openTurnContext(sources).forEach((revision, name) => {
    delivered.set(name, revision);
  });
};

/** A block due from one source, with the source's name. */
export type DueTurnContextBlock = TurnContextBlock & { readonly name: string };

/**
 * The block of each source that has one due for a conversation that received
 * `delivered`, in the sources' order. Each source reads once.
 */
export const dueTurnContext = Effect.fn("TurnContext.due")(function* (
  delivered: ReadonlyMap<string, string>,
  sources: readonly TurnContextSource[],
) {
  const read = yield* Effect.forEach(sources, (source) =>
    source
      .read(delivered.get(source.name))
      .pipe(Effect.map((block) => ({ block, name: source.name }))),
  );
  return read.flatMap(({ block, name }) =>
    block === undefined ? [] : [{ ...block, name }],
  );
});

/** Counts each block as received by the conversation, once its runtime took it. */
export const markTurnContextDelivered = (
  delivered: Map<string, string>,
  due: readonly DueTurnContextBlock[],
): void => {
  due.forEach(({ name, revision }) => {
    delivered.set(name, revision);
  });
};

/**
 * Sends one turn led by the block of each source that has one due, in the
 * sources' order and ahead of the turn's text. Each source reads once, before
 * the send, so a change made while the turn runs reaches the next turn or a
 * steer. A revision counts as received when `send` succeeds, never before: a
 * refused prompt leaves the block due.
 */
const composeTurnMessage = (
  due: readonly DueTurnContextBlock[],
  text: string,
  maxPromptBytes: number | undefined,
) => {
  const blocks = due.map(({ block }) => block);
  return maxPromptBytes === undefined
    ? {
        deliveredIndexes: due.map((_, index) => index),
        message: [...blocks, text].join("\n\n"),
      }
    : fitComposedPromptWithDelivery(blocks, text, maxPromptBytes);
};

export const sendWithTurnContext = Effect.fn("TurnContext.send")(function* <
  TSent,
  TError,
  TRequirements,
>(input: {
  readonly delivered: Map<string, string>;
  readonly maxPromptBytes?: number;
  readonly send: (
    message: string,
  ) => Effect.Effect<TSent, TError, TRequirements>;
  readonly sources: readonly TurnContextSource[];
  readonly text: string;
}) {
  const due = yield* dueTurnContext(input.delivered, input.sources);
  const fitted = composeTurnMessage(due, input.text, input.maxPromptBytes);
  if (fitted === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError("frame_too_large", "Prompt exceeds runtime limit."),
    );
  const sent = yield* input.send(fitted.message);
  const deliveredSet = new Set(fitted.deliveredIndexes);
  markTurnContextDelivered(
    input.delivered,
    due.filter((_, index) => deliveredSet.has(index)),
  );
  return sent;
});
