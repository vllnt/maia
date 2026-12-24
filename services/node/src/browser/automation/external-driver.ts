import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Ref, Schema, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  actionFailed,
  type BrowserActionInput,
  type PageDriver,
  refNotFound,
} from "./driver.js";

/** The one daemon name each Session's private directory holds. */
export const DAEMON_SESSION = "maia";

/** One run of the CLI: its exit code and its standard output. */
export type Run = { readonly exitCode: number; readonly stdout: string };

/** Where a Session's page lives: its CDP endpoint, and the directory that holds its daemon. */
export type BrowserAutomationTarget = {
  readonly directory: string;
  readonly endpoint: string;
};

/** The limits a Session's daemon runs under. */
export type BrowserAutomationLimits = {
  readonly actionTimeoutMilliseconds: number;
  readonly idleMilliseconds: number;
};

type Command = {
  readonly arguments_: readonly string[];
  readonly input?: string;
};

/**
 * The external automation CLI on the Node's PATH, at the pinned release.
 * The Node alone runs it, with fixed commands against one Session's own
 * browser; the agent never reaches it.
 */
export type BrowserAutomation = {
  readonly run: (
    target: BrowserAutomationTarget,
    limits: BrowserAutomationLimits,
    command: Command,
  ) => Effect.Effect<Run, NodeRuntimeError>;
};

/** One command's answer as the CLI writes it with `--json`. */
const answerSchema = Schema.Struct({
  data: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  result: Schema.optional(Schema.Unknown),
  success: Schema.Boolean,
});

type Answer = typeof answerSchema.Type;

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(answerSchema),
);

const decodeBatch = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(answerSchema)),
);

const decodeSnapshot = Schema.decodeUnknownEffect(
  Schema.Struct({ snapshot: Schema.String }),
);

const UNKNOWN_REF = "Unknown ref: ";

/** A failed answer as the Node's typed failure; a ref the CLI no longer knows is `browser_ref_not_found`. */
const failedAnswer = (answer: Answer | undefined, ref?: string) => {
  const error = answer?.error ?? "";
  return ref !== undefined && error.startsWith(UNKNOWN_REF)
    ? refNotFound(ref)
    : actionFailed(
        `The browser automation failed: ${(error.split("\n")[0] ?? "").slice(0, 160)}`,
      );
};

const unreadable = () =>
  actionFailed("The browser automation sent an unreadable answer.");

/** The data of a single command's answer, or its failure. */
const dataOf = (run: Run): Effect.Effect<unknown, NodeRuntimeError> =>
  decodeAnswer(run.stdout).pipe(
    Effect.mapError(unreadable),
    Effect.flatMap((answer) =>
      answer.success
        ? Effect.succeed(answer.data ?? answer.result)
        : Effect.fail(failedAnswer(answer)),
    ),
  );

/**
 * The batch an action runs as, sent as JSON on standard input so no value
 * becomes a command-line flag. Text and keys follow `--`, which `fill` and
 * `press` would otherwise drop; `select` takes every value as given.
 */
export const actionBatch = (
  input: BrowserActionInput,
): readonly (readonly string[])[] => {
  const target = `@${input.ref}`;
  switch (input.action) {
    case "click":
      return [["click", target]];
    case "type":
      return [
        ["fill", target, "--", input.text ?? ""],
        ...(input.submit === true ? [["press", "--", "Enter"]] : []),
      ];
    case "press":
      return [
        ["focus", target],
        ["press", "--", input.key ?? ""],
      ];
    case "select":
      return [["select", target, ...(input.values ?? [])]];
  }
};

type Runner = (
  arguments_: readonly string[],
  input?: string,
) => Effect.Effect<Run, NodeRuntimeError>;

const actWith =
  (run: Runner): PageDriver["act"] =>
  (input) =>
    run(["batch", "--bail"], JSON.stringify(actionBatch(input))).pipe(
      Effect.flatMap((result) =>
        decodeBatch(result.stdout).pipe(
          Effect.mapError(unreadable),
          Effect.flatMap((answers) => {
            const failed = answers.find(({ success }) => !success);
            return failed === undefined && result.exitCode === 0
              ? Effect.void
              : Effect.fail(failedAnswer(failed, input.ref));
          }),
        ),
      ),
    );

/** Reads the PNG the CLI wrote into the Session's directory, and removes it. */
const takeFile = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const png = yield* fileSystem.readFile(path);
    yield* Effect.ignore(fileSystem.remove(path));
    return png;
  }).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.mapError(() =>
      actionFailed("The browser automation wrote no screenshot."),
    ),
  );

const driverOver = (
  run: Runner,
  target: BrowserAutomationTarget,
): PageDriver => {
  const path = join(target.directory, "screenshot.png");
  return {
    act: actWith(run),
    kind: "external",
    screenshot: (fullPage) =>
      run(["screenshot", ...(fullPage ? ["--full"] : []), path]).pipe(
        Effect.flatMap(dataOf),
        Effect.andThen(takeFile(path)),
      ),
    /** The interactive elements and headings: what an agent acts on, at a fraction of the full tree. */
    snapshot: () =>
      run(["snapshot", "-i"]).pipe(
        Effect.flatMap(dataOf),
        Effect.flatMap((data) =>
          Effect.mapError(decodeSnapshot(data), unreadable),
        ),
        Effect.map(({ snapshot }) => snapshot),
      ),
  };
};

const NOT_STREAMING = "Streaming is not enabled";

/** `stream disable`'s answer: a stream already off counts as turned off. */
const streamDisabled = (run: Run): Effect.Effect<void, NodeRuntimeError> =>
  decodeAnswer(run.stdout).pipe(
    Effect.mapError(unreadable),
    Effect.flatMap((answer) =>
      answer.success || (answer.error ?? "").startsWith(NOT_STREAMING)
        ? Effect.void
        : Effect.fail(failedAnswer(answer)),
    ),
  );

/** The process ID in the daemon's own PID file; empty while none runs. */
const daemonId = (directory: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* fileSystem.readFileString(
      join(directory, `${DAEMON_SESSION}.pid`),
    );
    return text.trim();
  }).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.orElseSucceed(() => ""),
  );

/**
 * A runner that keeps the daemon's live-view stream, a loopback listener
 * the Node never uses, turned off. Its first command starts the daemon and
 * turns the stream off. When a daemon dies the CLI starts a new one with
 * the stream on, so after each command a new daemon ID turns it off again.
 */
const streamOff = (
  run: Runner,
  directory: string,
): Effect.Effect<Runner, NodeRuntimeError> =>
  Effect.gen(function* () {
    const disable = Effect.flatMap(run(["stream", "disable"]), streamDisabled);
    yield* disable;
    const first = yield* daemonId(directory);
    if (first === "")
      return yield* Effect.fail(
        actionFailed("The browser automation named no daemon."),
      );
    const daemon = yield* Ref.make(first);
    const keepOff = Effect.gen(function* () {
      if ((yield* daemonId(directory)) === (yield* Ref.get(daemon))) return;
      yield* disable;
      yield* Ref.set(daemon, yield* daemonId(directory));
    });
    return (arguments_, input) =>
      run(arguments_, input).pipe(
        Effect.exit,
        Effect.flatMap((exit) => Effect.andThen(keepOff, exit)),
      );
  });

/**
 * The page driver over the automation CLI for one Session's browser, with
 * the daemon's stream kept off. The scope's end closes the daemon, even
 * when opening failed after it started.
 */
export const openAutomationDriver = (
  automation: BrowserAutomation,
  target: BrowserAutomationTarget,
  limits: BrowserAutomationLimits,
): Effect.Effect<PageDriver, NodeRuntimeError, Scope.Scope> => {
  const run: Runner = (arguments_, input) =>
    automation.run(target, limits, {
      arguments_,
      ...(input === undefined ? {} : { input }),
    });
  return Effect.addFinalizer(() => Effect.ignore(run(["close"]))).pipe(
    Effect.andThen(streamOff(run, target.directory)),
    Effect.map((guarded) => driverOver(guarded, target)),
  );
};
