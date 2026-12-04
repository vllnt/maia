import { Effect, MutableRef, Predicate, Semaphore } from "effect";

/** The tools a worker's list names and the groups it loaded to get them. */
type Shown = {
  readonly loaded: readonly string[];
  readonly tools: ReadonlySet<string>;
};

/** One `session.tools.show` call; `load` names the groups the list keeps loaded. */
type ReadList<TAnswer, TRequirements> = (payload: {
  readonly load?: readonly string[];
}) => Effect.Effect<TAnswer, never, TRequirements>;

/**
 * A worker's tool list as the Node shows it (TS-1). The Node decides the
 * list from the Session's facts; this keeps its last answer and the groups
 * the Session loaded, which live as long as the server.
 */
export type SessionToolList<TAnswer, TRequirements> = {
  /** The list names this tool now. */
  readonly names: (tool: string) => boolean;
  /**
   * Asks the Node for the list again, with the loaded groups and any the
   * payload adds, one read at a time so no read drops a group another
   * loaded. `changed` says the names differ from the last answer; a failed
   * read keeps that answer.
   */
  readonly show: (
    payload: unknown,
  ) => Effect.Effect<
    { readonly answer: TAnswer; readonly changed: boolean },
    never,
    TRequirements
  >;
};

const stringsAt = (value: unknown, key: string): readonly string[] => {
  const found: unknown = Predicate.hasProperty(value, key)
    ? value[key]
    : undefined;
  return Array.isArray(found) ? found.filter(Predicate.isString) : [];
};

const shownOf = (answer: { readonly ok: boolean }): Shown | undefined =>
  answer.ok &&
  Predicate.hasProperty(answer, "value") &&
  Predicate.hasProperty(answer.value, "tools")
    ? {
        loaded: stringsAt(answer.value, "loaded"),
        tools: new Set(stringsAt(answer.value, "tools")),
      }
    : undefined;

const sameNames = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((name) => right.has(name));

/** The list that starts from the Node's first answer and follows its later ones. */
const listFrom = <TAnswer extends { readonly ok: boolean }, TRequirements>(
  read: ReadList<TAnswer, TRequirements>,
  start: Shown,
): SessionToolList<TAnswer, TRequirements> => {
  const shown = MutableRef.make(start);
  const oneAtATime = Semaphore.makeUnsafe(1);
  return {
    names: (tool) => MutableRef.get(shown).tools.has(tool),
    show: (payload) =>
      Effect.suspend(() => {
        const before = MutableRef.get(shown);
        const load = [
          ...new Set([...before.loaded, ...stringsAt(payload, "load")]),
        ];
        return Effect.map(read({ load }), (answer) => {
          const after = shownOf(answer) ?? before;
          MutableRef.set(shown, after);
          return { answer, changed: !sameNames(before.tools, after.tools) };
        });
      }).pipe(Semaphore.withPermit(oneAtATime)),
  };
};

/**
 * Reads the list once, so the first `tools/list` never races that round
 * trip. A failed read gives no list and the server names every tool of the
 * role, as it did before the Node projected one: the role gate still answers
 * each call.
 */
export const makeSessionToolList = <
  TAnswer extends { readonly ok: boolean },
  TRequirements,
>(
  read: ReadList<TAnswer, TRequirements>,
): Effect.Effect<
  SessionToolList<TAnswer, TRequirements> | undefined,
  never,
  TRequirements
> =>
  Effect.map(read({}), (first) => {
    const start = shownOf(first);
    return start === undefined ? undefined : listFrom(read, start);
  });
