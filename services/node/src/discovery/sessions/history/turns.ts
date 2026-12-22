import type { SessionHistoryMessage } from "@maiaos/protocol";

/** A Maia turn of the Session and the executor's own key for it, when it kept one. */
type TurnKey = {
  readonly dispatching?: true;
  readonly handoffFrom?: string;
  readonly nativeTurnId?: string;
  readonly turnId: string;
};

/** The native key of the turn that may carry a handoff, and the source the Node recorded for it. */
type Handoff = { readonly from: string; readonly key: string };

/** The Session's turns as a read names them. */
export type Keyed = {
  /** The turn a read may name before the Node saves its native key; see `dispatchingOf`. */
  readonly dispatching?: Dispatching;
  /** The Session's first message, which alone may carry a handoff; absent for any other Session. */
  readonly handoff?: Handoff;
  /** The Maia turn of each native key; empty for a native session Maia does not hold. */
  readonly turns: ReadonlyMap<string, string>;
};

/**
 * The Maia turn of each native key a transcript carries, as the Node kept it
 * when the turn started: the UUID of the person message that started the
 * turn for Claude Code, the ID Codex gave the turn for Codex.
 */
const turnsByKey = (keys: readonly TurnKey[]): ReadonlyMap<string, string> =>
  new Map(
    keys.flatMap(({ nativeTurnId, turnId }): [string, string][] =>
      nativeTurnId === undefined ? [] : [[nativeTurnId, turnId]],
    ),
  );

/** A dispatched turn waiting on its native key, and the key the Node saved for the turn before it. */
type Dispatching = { readonly afterKey: string; readonly turnId: string };

/**
 * The Session's dispatched turn waiting on its native key (the database holds
 * at most one active turn per Session), when the turn before it has a saved
 * key. A turn between them that ended without its key, such as one a person
 * interrupted while it dispatched, may have left items under a key the Node
 * never learned, so the read names none.
 */
const dispatchingOf = (keys: readonly TurnKey[]): Dispatching | undefined => {
  const index = keys.findIndex(({ dispatching }) => dispatching === true);
  if (index < 1) return undefined;
  const afterKey = keys[index - 1]?.nativeTurnId;
  const turnId = keys[index]?.turnId;
  return afterKey === undefined || turnId === undefined
    ? undefined
    : { afterKey, turnId };
};

const handoffOf = (keys: readonly TurnKey[]): Handoff | undefined => {
  const first = keys.find(({ handoffFrom }) => handoffFrom !== undefined);
  return first?.handoffFrom === undefined || first.nativeTurnId === undefined
    ? undefined
    : { from: first.handoffFrom, key: first.nativeTurnId };
};

export const keyedOf = (keys: readonly TurnKey[]): Keyed => {
  const dispatching = dispatchingOf(keys);
  const handoff = handoffOf(keys);
  return {
    ...(dispatching === undefined ? {} : { dispatching }),
    ...(handoff === undefined ? {} : { handoff }),
    turns: turnsByKey(keys),
  };
};

/** Maps each entry in order, naming the Maia turn its native key belongs to. */
export const mapped = <TEntry>(
  entries: readonly TEntry[],
  context: {
    readonly key: (entry: TEntry) => string | undefined;
    readonly map: (
      index: number,
      entry: TEntry,
    ) => SessionHistoryMessage | undefined;
    readonly offset: number;
    readonly turns: ReadonlyMap<string, string>;
  },
): readonly SessionHistoryMessage[] =>
  entries.flatMap((entry, position) => {
    const message = context.map(context.offset + position, entry);
    if (message === undefined) return [];
    const key = context.key(entry);
    const turnId = key === undefined ? undefined : context.turns.get(key);
    return [turnId === undefined ? message : { ...message, turnId }];
  });

/**
 * Names the turn of each reply and tool after a user message that names
 * one, up to the next user message: Claude's transcript keys the turn's
 * prompt alone. A user message without a turn, such as a steer, ends it.
 */
export const withinTurns = (
  messages: readonly SessionHistoryMessage[],
): readonly SessionHistoryMessage[] => {
  let turnId: string | undefined;
  return messages.map((message) => {
    if (message.role === "user") {
      ({ turnId } = message);
      return message;
    }
    return turnId === undefined || message.turnId !== undefined
      ? message
      : { ...message, turnId };
  });
};
