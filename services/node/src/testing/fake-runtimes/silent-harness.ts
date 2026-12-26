import {
  type Cause,
  Deferred,
  Effect,
  Option,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";

import {
  makeScriptedTestProcess,
  type ManagedProcessExit,
  type ProcessResourceManagerService,
  unavailableProcessResourceManagerHealth,
} from "../../runtime/process/resource/index.js";

/** What a test reads from a silent harness. */
export type SilentHarness = {
  /** Processes launched and not yet released. */
  readonly active: Effect.Effect<number>;
  readonly manager: ProcessResourceManagerService;
  /** Fibers still reading a process's output. */
  readonly readers: Effect.Effect<number>;
  /** The method of each request left unanswered, in the order it came. */
  readonly unanswered: Queue.Dequeue<string>;
};

type Counters = {
  readonly active: Ref.Ref<number>;
  readonly readers: Ref.Ref<number>;
  readonly unanswered: Queue.Queue<string>;
};

const INITIALIZED = { userAgent: "maia_node/0.160.0 (test)" };
/** A request carries an id; a notification, which wants no answer, has none. */
const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Number, method: Schema.String }),
  ),
);
const ended: ManagedProcessExit = {
  code: 0,
  signal: JSON.parse("null") as null,
  state: "exited",
};

/** An output the process never closes: its reader ends by interruption alone. */
const watched = (
  counters: Counters,
  queue: Queue.Dequeue<Uint8Array, Cause.Done>,
) =>
  Stream.unwrap(
    Effect.as(
      Ref.update(counters.readers, (count) => count + 1),
      Stream.fromQueue(queue),
    ),
  ).pipe(Stream.ensuring(Ref.update(counters.readers, (count) => count - 1)));

/** Answers `initialize`, keeps every other request and answers none of them. */
const answer = (
  counters: Counters,
  output: Queue.Queue<Uint8Array, Cause.Done>,
  line: string,
) => {
  const request = Option.getOrUndefined(decodeRequest(line));
  if (request === undefined) return;
  if (request.method === "initialize")
    Queue.offerUnsafe(
      output,
      new TextEncoder().encode(
        `${JSON.stringify({ id: request.id, result: INITIALIZED })}\n`,
      ),
    );
  else Queue.offerUnsafe(counters.unanswered, request.method);
};

/** A standard input that reads what it gets line by line. */
const lineInput = (
  counters: Counters,
  output: Queue.Queue<Uint8Array, Cause.Done>,
) => {
  const decoder = new TextDecoder();
  const state = { pending: "" };
  return {
    close: Effect.void,
    write: (bytes: Uint8Array) =>
      Effect.sync(() => {
        const lines =
          `${state.pending}${decoder.decode(bytes, { stream: true })}`.split(
            "\n",
          );
        state.pending = lines.pop() ?? "";
        lines
          .filter((line) => line !== "")
          .forEach((line) => {
            answer(counters, output, line);
          });
      }),
  };
};

/** Ends the process; a second run counts no second release. */
const release = (
  counters: Counters,
  exit: Deferred.Deferred<ManagedProcessExit>,
) =>
  Deferred.succeed(exit, ended).pipe(
    Effect.flatMap((first) =>
      first ? Ref.update(counters.active, (count) => count - 1) : Effect.void,
    ),
    Effect.as({
      proof: "cooperative_group_complete" as const,
      state: "clean" as const,
    }),
  );

const launch = (counters: Counters, treeId: string) =>
  Effect.gen(function* () {
    const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const errors = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const exit = yield* Deferred.make<ManagedProcessExit>();
    yield* Ref.update(counters.active, (count) => count + 1);
    return makeScriptedTestProcess({
      exit: Deferred.await(exit),
      standardError: watched(counters, errors),
      standardInput: lineInput(counters, output),
      standardOutput: watched(counters, output),
      terminate: release(counters, exit),
      treeId,
    });
  });

/**
 * A process manager whose every process speaks the app-server protocol in
 * this process: it answers `initialize` and stays silent on every other
 * request, as a harness that does not know a method does. No child starts and
 * no timer runs, so a test clock alone decides when a deadline passes.
 */
export const makeSilentHarness: Effect.Effect<SilentHarness> = Effect.gen(
  function* () {
    const counters: Counters = {
      active: yield* Ref.make(0),
      readers: yield* Ref.make(0),
      unanswered: yield* Queue.unbounded<string>(),
    };
    const launched = yield* Ref.make(0);
    return {
      active: Ref.get(counters.active),
      manager: {
        activeCount: Ref.get(counters.active),
        health: Effect.succeed(unavailableProcessResourceManagerHealth),
        refresh: Effect.void,
        spawn: () =>
          Ref.updateAndGet(launched, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              launch(counters, `silent-${String(count)}`),
            ),
          ),
      },
      readers: Ref.get(counters.readers),
      unanswered: counters.unanswered,
    };
  },
);
