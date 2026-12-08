import { Deferred, Effect } from "effect";

type TraceKey =
  | "cacheWrite"
  | "cli"
  | "declares"
  | "do"
  | "event"
  | "executor"
  | "format"
  | "from"
  | "host"
  | "key"
  | "kind"
  | "model"
  | "reason"
  | "saw"
  | "scenario"
  | "session"
  | "sessionCost"
  | "state"
  | "status"
  | "text"
  | "turn"
  | "via";

/** One line of a fixture before redaction: flat strings under a closed set of keys. */
export type TraceEvent = Readonly<Partial<Record<TraceKey, string>>>;

type Waiter = {
  readonly done: Deferred.Deferred<true>;
  readonly matches: (event: TraceEvent) => boolean;
};

export type Trace = {
  readonly add: (event: TraceEvent) => void;
  readonly events: TraceEvent[];
  /** Ends once an event that matches has come, or at once when one has. */
  readonly until: (
    matches: (event: TraceEvent) => boolean,
  ) => Effect.Effect<void>;
};

/** What a run saw, in order, and a wait for an event that has not come yet. */
export const makeTrace = (): Trace => {
  const events: TraceEvent[] = [];
  const waiting: Waiter[] = [];
  return {
    add: (event) => {
      events.push(event);
      waiting
        .filter(({ matches }) => matches(event))
        .forEach(({ done }) => {
          Deferred.doneUnsafe(done, Effect.succeed(true));
        });
    },
    events,
    until: (matches) =>
      events.some(matches)
        ? Effect.void
        : Effect.flatMap(Deferred.make<true>(), (done) => {
            waiting.push({ done, matches });
            return Effect.asVoid(Deferred.await(done));
          }),
  };
};
